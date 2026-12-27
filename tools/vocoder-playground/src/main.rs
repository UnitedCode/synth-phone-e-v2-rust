//! Package the local audition as a single offline page. Never commit its audio.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    env,
    error::Error,
    fs::{self, File},
    io::{BufWriter, Write},
    path::Path,
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

// Use the same per-oscillator frequency and gain that entered the firmware
// renderer. Emit changes only, in sample coordinates relative to the take.
fn events(dir: &Path) -> Result<String> {
    let info = fs::read_to_string(dir.join("provenance.txt"))?;
    let value = |key: &str| {
        info.lines()
            .find_map(|s| s.strip_prefix(key))
            .ok_or("missing timing")
    };
    if value("sample_rate=")? != "44100" {
        return Err("Use 44100 Hz takes".into());
    }
    let start = (value("midi_window_start=")?.parse::<f64>()? * 44100.).round() as usize;
    let mut last = None;
    let mut changes = vec![];
    for (i, line) in fs::read_to_string(dir.join("harmony-targets.csv"))?
        .lines()
        .skip(1)
        .enumerate()
    {
        let row = line
            .split(',')
            .skip(1)
            .map(str::parse::<f32>)
            .collect::<std::result::Result<Vec<_>, _>>()?;
        if row.len() != 16 || !row.iter().all(|n| n.is_finite() && *n >= 0.) {
            return Err("invalid MIDI row".into());
        }
        if i * 256 + 256 <= start || last.as_ref() == Some(&row) {
            continue;
        }
        changes.push(format!(
            "[{},{}]",
            (i * 256).saturating_sub(start),
            row.iter()
                .map(|v| v.to_string())
                .collect::<Vec<_>>()
                .join(",")
        ));
        last = Some(row);
    }
    if changes.is_empty() {
        return Err("missing MIDI data".into());
    }
    Ok(format!("[{}]", changes.join(",")))
}

fn main() -> Result<()> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let [wasm, one, first, two, second, page] = args.as_slice() else {
        return Err("usage: vocoder-playground engine.wasm voice1.flac render1 voice2.flac render2 new.html".into());
    };
    let rows = [events(Path::new(first))?, events(Path::new(second))?];
    let mut out = BufWriter::new(File::create_new(page)?);
    out.write_all(include_bytes!("../panel.html"))?;
    for (name, data) in [("wasm", wasm), ("take0", one), ("take1", two)] {
        write!(
            out,
            "<script type=application/octet-stream id={name}>{}</script>",
            STANDARD.encode(fs::read(data)?)
        )?;
    }
    write!(
        out,
        "<script>{}</script><script>const schedules=[{},{}];\n{}</script></body></html>",
        include_str!("../audio.js"),
        rows[0],
        rows[1],
        include_str!("../panel.js")
    )?;
    out.flush()?;
    Ok(())
}
