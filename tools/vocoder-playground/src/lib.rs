//! Interactive desktop variant of the streaming filter bank in DSP 0e4e64a.
//! The browser supplies one non-overlapping hop at a time. No allocation or
//! audio device access in the kernel. A host test compares the default bank
//! against the firmware entry point after undoing its window.
use std::{cell::RefCell, f32::consts::TAU};

const RATE: f32 = 44100.;
const N: usize = 256;
const MAX: usize = 40;

#[repr(C)]
struct Block {
    mic: [f32; N],
    notes: [f32; 16],
    controls: [f32; 16],
    out: [f32; N],
    meters: [f32; MAX],
}

impl Block {
    const fn new() -> Self {
        Self {
            mic: [0.; N],
            notes: [0.; 16],
            controls: [
                28., 2.22, 9.71, 100., 0., 0., 50., 0., 0., 0., 0., 5., 2300., 100., 0., 0.,
            ],
            out: [0.; N],
            meters: [0.; MAX],
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Filter {
    z1: f32,
    z2: f32,
}

#[derive(Clone, Copy)]
struct Coeff {
    b: f32,
    a1: f32,
    a2: f32,
}

impl Coeff {
    fn band(hz: f32, width: f32) -> Self {
        let alpha = 0.5 * (hz + 460.) * width * TAU / RATE;
        let inv = 1. / (1. + alpha);
        Self {
            b: alpha * inv,
            a1: 2. * libm::cosf(TAU * hz / RATE) * inv,
            a2: (alpha - 1.) * inv,
        }
    }
    fn filter(self, s: &mut Filter, x: f32) -> f32 {
        let bx = self.b * x;
        let y = bx + s.z1;
        s.z1 = s.z2 + self.a1 * y;
        s.z2 = self.a2 * y - bx;
        y
    }
    fn cascade(self, filters: &mut [Filter; 2], x: f32) -> f32 {
        let y = self.filter(&mut filters[0], x);
        self.filter(&mut filters[1], y)
    }
}

#[derive(Clone, Copy, Default)]
struct Channel {
    mic: [Filter; 2],
    synth: [Filter; 2],
    env: f32,
    smooth: f32,
}
struct Engine {
    channels: [Channel; MAX],
    phases: [[f32; 2]; 8],
    seed: u32,
    noise_seed: u32,
    previous: f32,
    count: usize,
    controls: [f32; 16],
    tail: f32,
    frozen: bool,
}

fn random(seed: &mut u32) -> f32 {
    *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
    *seed as i32 as f32 / 2147483648.
}

fn wave(p: &mut f32, step: f32, shape: f32) -> f32 {
    *p += step;
    *p -= p.floor();
    let saw = 2. * *p - 1.;
    let tri = 4. * (*p - 0.5).abs() - 1.;
    let square = if *p < 0.5 { 1. } else { -1. };
    if shape <= 0. {
        saw + (saw - tri) * shape
    } else {
        saw + (square - saw) * shape
    }
}

impl Engine {
    fn new() -> Self {
        Self {
            channels: [Channel::default(); MAX],
            phases: [[0.; 2]; 8],
            seed: 1,
            noise_seed: 156,
            previous: 0.,
            count: 0,
            controls: Block::new().controls,
            tail: 0.,
            frozen: false,
        }
    }
    fn process(&mut self, b: &mut Block) {
        // Smooth continuous knobs across hops. Rebuild the bank on a band
        // count change rather than retuning ringing filters by several octaves.
        let count = (b.controls[0] as usize).clamp(8, MAX);
        let rebuild = self.count != count;
        if rebuild {
            self.channels.fill(Channel::default());
            self.controls = b.controls;
            self.count = count;
            self.frozen = false;
        } else {
            for (value, target) in self.controls.iter_mut().zip(b.controls) {
                *value += 0.32 * (target - *value);
                if (*value - target).abs() < 0.0001 {
                    *value = target;
                }
            }
        }
        let [_, att, rel, width, formant, shift, shape, pitch, detune, noise, drive, ess, crossover, mix, tilt, _] =
            self.controls;
        let ratio = (pitch / 12.).exp2();
        let spread = (detune / 1200.).exp2();
        let shape = (shape - 50.) / 50.;
        let voices = b.notes.chunks_exact(2).filter(|n| n[0] > 0.).count().max(1) as f32;
        let mut carrier = [0.; N];
        for (phase, note) in self.phases.iter_mut().zip(b.notes.chunks_exact(2)) {
            if note[0] <= 0. {
                continue;
            }
            let step = (note[0] * ratio / RATE).min(0.45);
            let gain = note[1] / voices;
            for x in &mut carrier {
                let a = wave(&mut phase[0], step, shape);
                let d = wave(&mut phase[1], step * spread, shape);
                *x += gain * (a + (d - a) * 0.42 * (detune / 3.).min(1.));
            }
        }
        let mut energy = 0.;
        let mut edges = 0.;
        let mut peak = 0f32;
        for (&x, &s) in b.mic.iter().zip(&carrier) {
            let dx = x - self.previous;
            self.previous = x;
            energy += x * x;
            edges += dx * dx;
            peak = peak.max(s.abs());
        }
        let unvoiced = ((edges / (energy + 1e-15) * (RATE / 48000.) * (RATE / 48000.) - 0.04) * 5.)
            .clamp(0., 1.);
        let mut hiss = [0.; N];
        for (h, c) in hiss.iter_mut().zip(&mut carrier) {
            *h = random(&mut self.seed) * peak * (ess * 0.2);
            *c += (0.38 * random(&mut self.noise_seed) * peak - *c) * (noise / 100.);
        }
        b.out.fill(0.);
        b.meters.fill(0.);
        // Preserve the frequency span when sweeping channel count.
        let spacing = libm::powf(1.116, 27. / (count - 1) as f32);
        let width = 0.158 * (width / 100.) * ((spacing - 1.) / 0.116);
        let ratio = (formant / 12.).exp2();
        let offset = libm::powf(spacing, -shift);
        let attack = 1000. / (att * RATE);
        let release = 1000. / (rel * RATE);
        let mut hz = 110.;
        let mut held = false;
        for (band, ch) in self.channels[..count].iter_mut().enumerate() {
            let f = (((hz + 460.) * offset - 460.) / ratio).clamp(45., 19000.);
            let analysis = Coeff::band(f, width);
            let synthesis = Coeff::band(hz, width);
            let treble = (hz / 1000.).log2().clamp(-2., 2.) * 0.5;
            let gain = (1.45 + hz * 0.0068).min(19.)
                * 10f32.powf(tilt * treble / 20.)
                * if band % 2 == 0 { 1. } else { -1. };
            let breath = ((hz - crossover) * 0.0005).clamp(0., 1.) * (0.025 + unvoiced * 0.225);
            for (i, x) in b.mic.iter().enumerate() {
                let level = analysis.cascade(&mut ch.mic, *x).abs();
                if !self.frozen {
                    let diff = level - ch.env;
                    ch.env += diff * if diff > 0. { attack } else { release };
                    ch.smooth += (ch.env - ch.smooth) * attack;
                }
                let y = synthesis.cascade(&mut ch.synth, carrier[i] + breath * hiss[i]);
                b.out[i] += gain * y * ch.smooth;
            }
            if peak == 0. {
                ch.synth = [Filter::default(); 2];
            }
            b.meters[band] = ch.smooth;
            held |= ch.smooth > 1e-4;
            hz = (hz + 460.) * spacing - 460.;
        }
        self.frozen = b.controls[15] > 0.5 && held;
        // Fold the four squared Hann windows and vocal trim into unity-ish
        // monitor gain. Smooth topology switches and cap extreme experiments.
        let drive = drive * 0.12;
        for (i, y) in b.out.iter_mut().enumerate() {
            let wet = *y * (1. + drive).sqrt() / (1. + drive * y.abs());
            let mixed = 1.124 * (wet * (mix * 0.01) + b.mic[i] * (1. - mix * 0.01));
            let fade = if rebuild {
                (i as f32 / 128.).min(1.)
            } else {
                1.
            };
            *y = (self.tail * (1. - fade) + mixed * fade).clamp(-0.8, 0.8);
        }
        self.tail = b.out[N - 1];
    }
}

// The worklet owns one instance. Its shared float block has a stable address
// for the lifetime of the instance. No host writes during an exported call.
thread_local! {
    static LAB:RefCell<(Block,Engine)>=RefCell::new((Block::new(),Engine::new()));
}
#[no_mangle]
pub extern "C" fn block() -> *mut f32 {
    LAB.with(|x| x.borrow_mut().0.mic.as_mut_ptr())
}
#[no_mangle]
pub extern "C" fn reset() {
    LAB.with(|x| x.borrow_mut().1 = Engine::new())
}
#[no_mangle]
pub extern "C" fn tick() {
    LAB.with(|x| {
        let (b, e) = &mut *x.borrow_mut();
        e.process(b);
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use synthphone_e_vocal_dsp::{
        audio::{Oscillator, Waveform},
        dsp::{Fft1024, FftOps},
        process_vocal_effects_1024_stream, MusicalSettings, ProcessingMode, VocalEffectsConfig,
        VocalStreamState,
    };

    #[test]
    fn default_filter_bank_tracks_the_pinned_firmware() {
        let mut b = Block::new();
        let mut engine = Engine::new();
        b.notes[..4].copy_from_slice(&[146.83, 1., 220., 1.]);
        let mut a = Oscillator::new(146.83, RATE, Waveform::Saw);
        let mut c = Oscillator::new(220., RATE, Waveform::Saw);
        let mut reference = VocalStreamState::new();
        let cfg = VocalEffectsConfig {
            sample_rate: RATE,
            ..Default::default()
        };
        let settings = MusicalSettings {
            mode: ProcessingMode::Vocode,
            ..Default::default()
        };
        let mut voice = [0.; 1024];
        let mut synth = [0.; 1024];
        let mut seed = 73;
        let mut history = [0.; 1024];
        let window = Fft1024::get_hann_window();
        let (mut err, mut energy) = (0f64, 0f64);
        for hop in 0..96 {
            voice.copy_within(N.., 0);
            synth.copy_within(N.., 0);
            for i in 0..N {
                let t = (hop * N + i) as f32 * TAU / RATE;
                let tone = 0.03 * (210. * t).sin() + 0.018 * (840. * t).sin();
                let hiss = if hop % 17 < 3 { 0.022 } else { 0.001 };
                b.mic[i] = tone + hiss * random(&mut seed);
                voice[768 + i] = b.mic[i];
                synth[768 + i] = 0.5 * (a.next_carrier() + c.next_carrier());
            }
            engine.process(&mut b);
            history.copy_within(N.., 0);
            history[768..].copy_from_slice(&b.out);
            let wet = process_vocal_effects_1024_stream(
                &mut voice,
                Some(&mut synth),
                &mut [0.; 1024],
                &mut [0.; 1024],
                &mut [1.; 512],
                &mut [1.; 512],
                &mut reference,
                &cfg,
                &settings,
            );
            if hop >= 4 {
                for i in 256..512 {
                    let y = history[i] / 1.124 * window[i] * window[i];
                    err += f64::from(y - wet[i]).powi(2);
                    energy += f64::from(wet[i]).powi(2);
                }
            }
        }
        let relative = (err / energy).sqrt();
        assert!(relative < 0.002, "relative RMS error {relative}");
    }

    #[test]
    fn freeze_sustains_an_envelope_and_a_muted_carrier_releases_it() {
        let mut b = Block::new();
        let mut e = Engine::new();
        b.notes[..2].copy_from_slice(&[220., 1.]);
        b.mic = std::array::from_fn(|i| 0.05 * (i as f32 * 0.12).sin());
        for _ in 0..20 {
            e.process(&mut b);
        }
        b.controls[15] = 1.;
        e.process(&mut b);
        let held = b.meters;
        b.mic.fill(0.);
        for _ in 0..30 {
            e.process(&mut b);
        }
        assert_eq!(held, b.meters);
        assert!(b.out.iter().any(|x| x.abs() > 0.001));
        b.notes.fill(0.);
        e.process(&mut b);
        e.process(&mut b);
        assert_eq!(b.out, [0.; N]);
        b.controls[15] = 0.;
        for _ in 0..40 {
            e.process(&mut b);
        }
        assert!(b.meters.iter().all(|&x| x < 1e-6));
    }

    #[test]
    fn live_sweeps_stay_bounded_and_layout_matches_the_worklet() {
        assert_eq!(std::mem::size_of::<Block>(), 584 * 4);
        let mut b = Block::new();
        let mut e = Engine::new();
        b.notes[..2].copy_from_slice(&[440., 1.]);
        let mut seed = 13;
        for i in 0..500 {
            b.mic = std::array::from_fn(|_| 0.23 * random(&mut seed));
            b.controls = if i % 70 < 35 {
                [
                    8., 0.5, 2., 45., -12., -6., 0., -24., 0., 0., 0., 0., 800., 100., -12., 0.,
                ]
            } else {
                [
                    40., 35., 240., 200., 12., 6., 100., 24., 40., 100., 100., 10., 7500., 100.,
                    12., 0.,
                ]
            };
            e.process(&mut b);
            assert!(b.out.iter().all(|x| x.abs() <= 0.8));
            assert!(b.meters.iter().all(|x| x.is_finite() && x.abs() < 1.));
        }
    }
}
