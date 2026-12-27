# Synthphone Vocoder Lab

Open the generated HTML in a desktop browser and press **Play**. It works
offline. Start on the continuous vocal, enable **Loop**, then move **Bands**,
**Wave blend** and **Release**. Click the waveform to move the loop. The second
take opens at 19.2 seconds and preserves the MIDI rests.

- **Freeze** holds the current vowel shape over changing MIDI notes.
- **Dry solo** lets you hear the source. **Wet mix** blends it with the synth.
- Double-click a slider to recall one value. **Reset** recalls the selected preset.
- **Save preset** stores a setting in this browser. Use **Export preset** to take
  the JSON to another browser or to a new copy of the page.
- **Record** captures only the output, including live changes and volume. Press
  **Stop** to download a mono WAV. Recording also stops on pause, at the end of
  the take or after five minutes.

## Build a local listening copy

Use the same two prepared, locally authorized 44.1 kHz mono voice files and
MIDI track described in [audio testing](../../docs/audio-testing.md#MIDI-driven-vocoder-scenario).
The generated page contains both vocals and the MIDI performance data. Keep it
private and outside Git. Set `MIDI`, `CONTINUOUS` and `GATED` to the file paths.
Run from the firmware repository root with FFmpeg and Rust installed.

```sh
rustup target add wasm32-unknown-unknown
export CARGO_TARGET_DIR="$PWD/target"
HOST=$(rustc -vV | sed -n 's/^host: //p')
LAB=tools/audio-lab/Cargo.toml
PANEL=tools/vocoder-playground/Cargo.toml
mkdir -p "$CARGO_TARGET_DIR"
OUT=$(mktemp -d "$CARGO_TARGET_DIR/lab.XXXXXX")

cargo build --release --locked --target "$HOST" --manifest-path "$LAB" --example midi_vocoder
REPLAY="$CARGO_TARGET_DIR/$HOST/release/examples/midi_vocoder"
"$REPLAY" "$MIDI" "$CONTINUOUS" "$OUT/first" 2 --window 43.2 60 --legato
"$REPLAY" "$MIDI" "$GATED" "$OUT/second" 2 19.2
ffmpeg -i "$CONTINUOUS" -sample_fmt s32 -bits_per_raw_sample 24 "$OUT/first.flac"
ffmpeg -i "$GATED" -sample_fmt s32 -bits_per_raw_sample 24 "$OUT/second.flac"

cargo test --locked --target "$HOST" --manifest-path "$PANEL" --lib
cargo build --release --locked --target wasm32-unknown-unknown --manifest-path "$PANEL" --lib
cargo run --release --locked --target "$HOST" --manifest-path "$PANEL" -- \
  "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/vocoder_playground.wasm" \
  "$OUT/first.flac" "$OUT/first" "$OUT/second.flac" "$OUT/second" \
  "$OUT/Vocoder-Lab.html"
```

The host packer reads the lab's frequency and gain traces. The browser adapter
passes 256-sample hops to a Rust WebAssembly engine. The default bank follows
DSP `0e4e64a` and the test checks the window-adjusted response against that pin.
For live manipulation the lab starts fresh oscillator phases at seek points,
approximates the overlap-add gain and smooths parameter changes. It is an
audition tool. Presets, extra channels and browser playback do not change the
phone or establish its real-time CPU budget.
