# Automated vocal testing

For booting the complete production firmware with modeled audio IO, see the
[virtual Daisy guide](virtual-daisy.md). This page covers the faster desktop DSP
lab and its wider parameter sweeps.

The Rust audio lab runs the firmware's actual pinned vocal DSP on a desktop. It
shares `src/vocal_frame.rs` with the firmware, imports the device's audio constants,
and checks that the DSP revision and its locked dependencies match. It needs no
Daisy, audio interface, Python, or flashing step.

It replays the input history, phase/envelope state, ring wraparound, hop scheduling
and overlap-add of the current vocal path. This is **audio simulation**, not a
cycle-accurate STM32H750 or complete firmware emulator. The simulation assumes each
FFT task completes before the next hop and runs after the current DMA block. RTIC
preemption, DMA/cache coherence, codec conversion, UI/MIDI load and analog circuitry
are outside its scope. The synth/drum mix and non-default output effects are also
outside this first version.

## Run it

Run from the repository root. An explicit host target overrides the firmware's
default ARM target on macOS, Linux and Windows shells with equivalent syntax:

```sh
LAB_HOST=$(rustc -vV | sed -n 's/^host: //p')
cargo test --release --locked --manifest-path tools/audio-lab/Cargo.toml --target "$LAB_HOST"
cargo run --release --locked --manifest-path tools/audio-lab/Cargo.toml --target "$LAB_HOST" -- sweep audio-lab-results
```

The sweep generates:

- `pitch.csv`: 720 cases across 24 keys, five vocal pitches, two harmonic shapes,
  and three formant settings. Inputs are 35 cents sharp. The target comes from an
  independent semitone/scale oracle; output pitch comes from normalized
  autocorrelation, rather than the DSP's own HPS/YIN estimate.
- `controls.csv`: whether changing correction strength and transition speed
  actually changes rendered audio.
- `summary.txt`: failures, newly failing cases, and improvements.
- Eight short WAVs: sine/bright inputs and outputs with each formant setting.

A pitch case passes when the sustained output has a measurable pitch within
20 cents of its independently calculated target, nonzero RMS, no non-finite samples
and no fully silent hops. The analysis omits startup and tail. The threshold is an
initial engineering criterion, not a guarantee of natural-sounding vocals.

`sweep` exits unsuccessfully if a previously passing case fails. Existing failures
are listed by case ID in `tools/audio-lab/known-pitch-failures.csv`; they remain
visible as failures in every report. Do not add entries to hide regressions. Remove
an entry when its fix is verified on both supported host platforms. To require
**every** case and control-response check to pass, add `--strict`:

```sh
cargo run --release --locked --manifest-path tools/audio-lab/Cargo.toml --target "$LAB_HOST" -- sweep audio-lab-results --strict
```

The November pitch audit reaches strict acceptance on macOS and Linux. See
[pitch and WAV audit](pitch-audit.md) for the fixes, measurement corrections and
remaining limits. The historical baseline below used an older estimator and an
incorrect target mapping for six minor keys; its failure count is not a count of
independently confirmed DSP defects.

## Reproduce vocal issue evidence

The original 2026-11-13 audit on `main` (`6b715db`) reproduced four defects.
On **`clankers-experiments`**, those four checks now run in the normal suite,
alongside four fixture controls and four carrier/formant/phrase regressions. They
assert the desired behavior with the original acceptance thresholds.

```sh
LAB_HOST=$(rustc -vV | sed -n 's/^host: //p')
export CARGO_TARGET_DIR="$PWD/target"
export CARGO_INCREMENTAL=0
cargo test --offline --release --locked --manifest-path tools/audio-lab/Cargo.toml --target "$LAB_HOST" --test vocal_issues
cargo run --offline --release --locked --manifest-path tools/audio-lab/Cargo.toml --target "$LAB_HOST" --example vocal_evidence -- audio-lab-results/vocal-evidence-NEW
```

The second command requires a new output directory and writes WAVs,
`measurements.csv` and `provenance.txt`. It uses the selected firmware DSP pin through the same
streaming entry point and overlap-add replay. All fixtures use exactly 48 kHz
for both processing and WAV headers, independent of the modeled device clock.

Each `*-ab.wav` plays A, a one-third-second gap, then B. Each segment is about
1.24 seconds including the DSP tail. A/B share one gain; neither segment is
independently normalized. These are synthetic vowels and broadband noise,
not human speech or physical-board captures. Append the original evidence
directory as an optional second argument to also produce `*-before-after-ab.wav`
files (archived original output first, experimental output second).

| File prefix | A | B | Expected behavior / original audit observation |
| --- | --- | --- | --- |
| `vocoder-grid` | Current vocoder: 200 Hz vowel, 440 Hz carrier | Known 440 Hz vowel reference with the same formant model | At least 90% of steady energy should follow carrier harmonics below 10 kHz; 5/12 source/target pairs fail, worst 66.87% retained |
| `unvoiced` | Pitch correction strength 0 | Current default strength 0.99 | Rejected unvoiced input should change by less than 1% relative RMS; measured 118.13% |
| `vocoder-formant` | Formant off | Male formant, ratio 0.5 | A meaningful formant adjustment should change output; measured exactly zero difference |
| `vocoder-backing` | MIDI lead and backing enabled | Backing group muted in the supplied MIDI gains | Group mute should change output; measured exactly zero difference |
| `pitch-formant-positive-control` | Pitch mode, formant off | Pitch mode, male formant | The same comparison detects a working formant control |
| `harmony-backing-positive-control` | Harmony, both groups enabled | Harmony, backing group muted | The same comparison detects a working group fader |

The carrier-grid measurement is a sinusoidal projection, not the DSP pitch
detector. Known carrier-pitch fixtures retain over 98% energy and a wrong-pitch
negative control is rejected. A 0.8-second measurement window contains integer
cycles for every tested carrier (110/220/330/440 Hz). The noise fixture is
independently checked with the public period detector: over 99% of windows
are rejected, while a known vowel is accepted. The 1%/5%/90% thresholds are
engineering acceptance criteria, not a claim about perceptual thresholds.

Backing tests now supply real `VoiceManager` frequencies and gain arrays through
the same carrier builder as the device, then into DSP; they do not emulate MIDI
interrupts. Gains must be applied before individual carrier notes are mixed,
because the DSP cannot recover those separate notes from one combined signal.
The original DSP-only backing test demonstrated the missing response but did
not enforce this ownership boundary. The updated test failed with unweighted
carrier generation before the gain multiplication was added.
The pitch reference demonstrates the
requested harmonic grid, not the exact timbre a repaired vocoder must produce.
This evidence does not establish real-vocal intelligibility or hardware timing.

The report also records scalar carrier attenuation. Its cancellation is
**diagnostic only**: carrier-level normalization can be intentional in a
vocoder, and is not counted as an independent defect. This experimental branch
uses fixed envelope calibration so that carrier faders remain linear; the
regression verifies 1/8 gain produces 1/8 RMS, and zero gain produces silence.

The experiment passes rejected unvoiced frames without pitch or formant
shifting and resets correction between phrases. Vocoding uses two spectral
moving averages to transfer the broad vocal envelope onto the original carrier,
with male/female settings warping that envelope. No bin-by-bin carrier
normalization is applied. Firmware, lab and ARM guest pin experimental DSP
`c29ac158fc04d19395d8cb43e0ea92d644fabaee`. Neither repository's `main` is changed.
The experimental render passes all 12 carrier cases with at least **99.94%**
of steady energy on the carrier grid. Rejected noise has zero difference
between correction strength 0 and 0.99; formant and backing controls now
produce different audio. Both formant modes retain the carrier pitch, and
a noise gap releases the previous phrase's correction.

Local verification on 2026-11-13: the host audio-lab suite and strict Clippy
pass; all 720 steady pitch cases pass the unchanged 20-cent limit. All 14
QEMU Cortex-M7 PCM cases match host output within 0.0001 peak error, and the
injected lost frame is detected. The production ARM release builds within
128 KiB flash (under 1 KiB remains after alignment); existing firmware compiler
warnings remain. QEMU executes the DSP test guest, not the complete device.
No board was flashed; real vocals, listening acceptance and physical timing
remain unverified.

### Streaming channel vocoder on the experimental branch

The device, host lab and Cortex-M7 guest use DSP `0e4e64a` through
`process_vocal_effects_1024_stream`. Keep the stream state across hops.
The 28 channels have matched analysis and synthesis band-pass filters. The
rectified voice controls the channel gains with about 2.2 ms attack and
9.7 ms release. The filters process only the 256 incoming samples, then the
1024-sample output history goes through the same overlap-add windows as dry
audio. Legacy stateless DSP calls still use spectral vocoding.

For a listening comparison, render the same mono speech and sung input with
the same carrier audio at full effect through `cbae532` (main), `2b68b77`
(previous experiment) and the new pin. Use raw lab output, match each excerpt
to −21 LUFS with constant gain and shuffle playback order. Try a 130.81 Hz
saw, a held 146.83 / 220 / 293.66 Hz chord and changes under a continuous
word. Compare vowel shape, note motion and word endings. Then switch the chord
between triangle, square and saw. Expect a softer, less articulate triangle.
The oscillator no longer adds a ramp to sparse carriers. The upper bands use
synthesized noise scaled by the carrier and the voice's high-frequency energy.

`vocal_issues` checks that unpitched input moving between two speech bands
moves the balance of a fixed chord, even with unrelated MIDI metadata. The DSP
suite checks that inverting the mic polarity leaves fully wet articulation
unchanged. Copying mic highs into the output would fail that check.

**Vocode Amount** (CC49) sets the linear dry/wet blend. The default is now
10, so silence with no carrier is intentional. **Vocode S** (CC51) controls
the noise excitation independently, from 0 (off) to 10 (twice the default
gain at 5). Both respond to MIDI values 0–127 and save automatically.
The 24th menu item extends the v2 record. Older 21–23 item records keep
their stored values and use defaults only for missing controls.

The updated release build leaves 68 bytes of the 128 KiB flash free on
the tested toolchain. All 23 Cortex-M7 guest fixtures agreed with the host
within 0.0001 peak error, including the dry, half and full mixes. The lost
frame control was detected. These tests do not measure the physical Seed's
worst-case real-time budget or include its analog microphone chain.

Real-vocal examples at amounts 2, 5 and 10 are retained under
`audio-lab-results/vocoder-amount-2026-11-13/`. Listening copies use constant
whole-file gain to a common RMS of 0.1. The unmatched amount-10 WAV is
byte-identical to the preceding fully wet `c29ac15` vocal render.

## Before/after with real vocals

`vocal_recording` renders an existing **mono** WAV through the selected DSP
revision, producing pitch correction, a 220 Hz saw-carrier vocoder and male
formant vocoder files. It uses the file's clock and records settings and PCM
statistics in `render.txt`; it does not generate or replace the vocal.

```sh
cargo run --offline --release --locked --manifest-path tools/audio-lab/Cargo.toml --target "$LAB_HOST" --example vocal_recording -- INPUT_MONO.wav NEW_OUTPUT_DIRECTORY 5
```

Settings are identical across revisions: fast correction at 99% strength in
C major, no octave shift, and the device's final vocal trim/ceiling. The optional
last argument sets vocoder amount 0–10 and defaults to 10 for a fully wet
comparison. The test uses a fixed key regardless of the recording.
For comparisons, use a separate replay kernel as in `midi_vocoder` and
record both exact DSP commit IDs. A blanket Cargo patch can also replace
the frozen baseline, invalidating the comparison.
Baselines predating `vocoder_mix` need the compatible frozen replay tool at
firmware `393ceeaa54589ce929e2675a3236527e336ae03a`; the original A/B below used it.
Keep unmatched outputs; use the existing `harmony_capture match` command for
constant whole-file playback gains, with no compression or extra effects.

The local 2026-11-13 comparison uses the previously authorized separated
`head-on-a-plate-stems/vocals.wav`, source seconds 30..40, left channel only,
with 0.35 input gain. Its 44,100 Hz clock is preserved. Baseline `4cf708a`
and experimental `c29ac15` use the same input and carrier. The final A/B files
play baseline, 0.6 seconds of silence, then experimental, with loudness matched
for listening; raw levels and provenance remain alongside them under the
ignored `audio-lab-results/real-vocal-ab-2026-11-13/` directory. Audio and source
recordings stay out of Git. These are host renders, not physical-board captures
or an automatic musical-quality grade.

## MIDI-driven vocoder scenario

`midi_vocoder` plays one selected SMF track through the device's VoiceManager
and saw-carrier builder, then applies the same real microphone recording to
the original and current vocoder kernels. It preserves note/rest timing,
sustain and pitch bend, and honors the global tempo map. Percussion is excluded;
select one melodic track with up to eight simultaneous held notes.

```sh
cargo run --offline --release --locked --manifest-path tools/audio-lab/Cargo.toml --target "$LAB_HOST" --example midi_vocoder -- SONG.mid VOCAL_MONO.wav NEW_OUTPUT_DIRECTORY TRACK_INDEX PREVIEW_START_SECONDS
```

Track indices are zero-based; preview start defaults to zero. The real mono
WAV must cover the complete MIDI duration (up to 600 seconds); it is not
automatically looped, stretched or replaced with synthetic vocals. The file's
sample rate configures both DSPs and carrier oscillators. Unmatched float WAVs,
matched ten-second previews, complete original/updated performances, MIDI-only
carrier preview and a provenance report are written to the chosen directory.
The before/after preview plays original, 0.6 seconds of silence, then updated.

The same renderer supports `--mode pitch` and `--mode harmony` (default:
`vocoder`). Both revisions use their complete streaming entry points with
independent state and identical settings, MIDI targets, replay timing and input.
Pitch uses 99% correction and speed 10; Harmony renders MIDI voices only with
`harmony_lead_gain = 0` by default; `--harmony-lead 0..1` includes the original
voice identically in both revisions. The report records the mode/config and the RMS of the
sample-by-sample before/after difference, including exact equality when zero.

For the local Hide and Seek audition, the source SMF is
`Downloads/other/hide-and-seek-imogen-heap.mid`. The existing `midi_reference`
notes-only merge retains all distinct held pitches (maximum eight); its
`--select-vocal-midi ... 0 127 1` reduction supplies the highest held pitch for
the autotune target. Both use MIDI seconds 0..30 with audition-only legato,
paired with Si Veo a Tu Mamá vocal seconds 100..130, left channel, gain 0.35,
native 44,100 Hz. This is a different-song vocal performance, not aligned
Hide and Seek lyrics. No vocal looping, splicing or resampling is used.
The initial `4cf708a`/`6cfec92` Harmony WAVs are byte-identical because that engine
was unchanged at that point. Autotune differs; neither difference size
nor equality establishes subjective musical quality. Four 96 kbps mono MP3s
are exported with common pre-encode RMS 0.07 under
`audio-lab-results/hide-seek-pitch-harmony-2026-11-13/` for sharing.

### Harmony pitch audit and regression proof

The first Harmony-audit DSP pin, shared by firmware, host lab and ARM guest, was
`67205e8a64103018a7972a5c485a1dc91a905761` on `clankers-experiments`.
Two public streaming audio tests first reproduced defects on the previous pin:

- A continuous 90 Hz singer targeting 220 Hz generated an unwanted 350 Hz
  partial at about 15% of the target's amplitude. FFT bin centres split one
  low vocal harmonic into separately shifted groups. Harmony now uses bounded
  phase-derived frequencies for harmonic ownership. The regression steps the
  singer through 90, 130, 200, 300, 440 and 590 Hz while holding 220 Hz, requiring
  tuning within 20 cents. The low-note output measures 219.99966 Hz, with the
  unwanted 350 Hz amplitude reduced to 0.00357% of the target (limit 3%).
- Unvoiced normalization's unity-gain shortcut omitted the original lead. With
  lead gain 0.5 and one harmony, the old output had gain 1 instead of the
  independent-voice power scale 0.74536. The shortcut now applies only when
  the lead is absent; otherwise its power and normalization both participate.
  Tests cover lead gains 0, 0.5 and 1, with one, two and four harmony voices.

The identical Hide and Seek MIDI window and Si Veo a Tu Mamá vocal passage
above were rendered again, using `--mode harmony`, both MIDI-only and with
`--harmony-lead 1`. The frozen `4cf708a` Harmony is also the pre-fix `6cfec92`
Harmony; its MIDI-only output compares byte-identical to the prior audition.
New output differs with RMS difference 0.002993 (MIDI-only) / 0.004908 (with
lead), and neither has quiet gaps in the measured steady region. These numbers
establish a change, not subjective improvement. Unmatched WAVs and provenance
are under `audio-lab-results/harmony-audit-2026-11-13-hide-seek*/`; 96 kbps mono
MP3s use matched whole-file RMS 0.07, about 361 KB per 30-second performance.
The optional lead A/B plays 30 seconds before, one second pause, then after.

Validation: 59 DSP tests and 153 host-lab tests pass, with strict host Clippy.
All 19 Cortex-M7 guest cases match host PCM exactly, including the new low
90 Hz voice and noise-with-lead cases; the injected missing frame is detected.
The production ARM release links: its last flash load segment ends at
`0x0801FEDC`, leaving only **292 bytes** of the 128 KiB region. No physical
flashing, listening acceptance or real-time deadline measurement is claimed.

For a continuous singing audition, add `--window MIDI_START DURATION --legato`.
The supplied vocal begins at the selected MIDI window and must cover that
duration. Legato holds the last note/chord through releases until the next
attack, keeping original attack timing and replacing the whole next chord.
It seeds the first chord for leading rests. This is an explicitly modified
audition, not unchanged SMF playback; the source MIDI and device's normal
NoteOff behavior stay intact. Both algorithms use the same legato carrier.

The supplied **Si Veo a Tu Mamá** stem provides an uninterrupted one-minute
passage at source seconds **100..160** (left channel, 0.35 input gain, native
44,100 Hz). The continuous audition uses HBFS MIDI seconds **43.2..103.2**,
track 2, with no vocal looping, splicing, resampling or added dry voice.
In 10 ms RMS windows below -60 dBFS, its input's longest quiet gap is 0.04s;
old/new vocoder output has at most 0.06s/0.14s, excluding pipeline startup/tail.
Legato renders reject gaps over 0.2s. This is an audio coverage check, not an
automatic claim about lyrical content or natural singing quality. The new
60-second listening files are matched to a common whole-file RMS. Evidence
is under `audio-lab-results/si-veo-midi-vocoder-2026-11-13/`.

The original DSP is a frozen **host-only dev dependency** at `4cf708a`, with an
exact exception in the dependency-parity test. Firmware and the ARM guest
retain only the current DSP. Both kernels use the same replay buffers and hop
timing; an independent constant-frame test checks the first job and overlap
positions, and the 17 ARM parity cases still pass.

The 2026-11-13 local scenario uses the supplied “Harder, Better, Faster,
Stronger” MIDI's **track 2, Pop Synth**, 351 notes with up to three held at once.
The selected melody is not a verified vocal transcription. Its full timeline
is 218.91 seconds; previews use MIDI seconds 19.2..29.2. The previously used
separated Head On A Plate vocal starts at its source second 10.8, left channel,
0.35 gain and native 44,100 Hz clock. Consequently the preview's voice is the
same original 30..40-second passage used earlier. No voice looping is needed.
This is not Daft Punk's voice, lyrics or a full General MIDI backing arrangement.

All comparisons here are fully vocoded: **no natural voice is mixed in**. The
additional `new80-old20` and `new90-old10` WAVs blend the *two algorithms* before
the final output trim, as listening previews. They do not change the device's
existing dry/wet Vocode Amount control. Preview versions are matched by constant
whole-file gain; full original/updated files share a common gain. The source
MIDI, recordings, generated audio and detailed provenance remain local under
the ignored `audio-lab-results/hbfs-midi-vocoder-2026-11-13/` directory.

### Vowel-dependent warbling and a strictly MIDI-gated audition

The earlier vowel-tracking experimental DSP pin was
`47cd58cfe7bb3c910c3996b7989399b6b671cd8c`. A new public-stream fixture
keeps the singer at 150 Hz while changing odd/even harmonic balance at 2 Hz,
with a held 220 Hz MIDI target. The previous tracker alternated registers;
82.03% of output energy fell outside the target's harmonic bands, allowing
the fixture's legitimate amplitude sidebands. The new output has about 0.01%
outside those bands. A positive control verifies that the source fixture's
own harmonic bands capture its energy. This is a controlled reproduction,
not a perceptual score for the song recording.

Period selection now compares interpolated NSDF peak heights with a 99%
relative gate instead of accepting an early peak at 93%. Streaming Harmony
also stops overriding the period's register from even/odd spectral strength.
The shared period detector feeds streaming PitchControl too; its existing
regressions pass. The pitch-detector sweep now covers every semitone from
MIDI 40 through 74 at three phases, alongside the earlier off-grid pitches.
Held-target tests also cover true 150/300/150 Hz octave changes and wide vibrato.

`harmony_pitch_trace INPUT_MONO.wav` now uses the file's native sample clock,
chronological windows without looping, and a longer past-window reference
every eight hops. The first 30 seconds of the selected real vocal produce
5,136 analysis windows: no period in 1,495 before / 1,374 after, and 44 before /
68 after near-octave steps. Those counts do **not** establish that every jump
is false or that perceived warbling is resolved; real sung changes, unvoiced
phonemes and the reference's longer window complicate this recording.
`source-pitch-trace-final.csv` preserves that diagnostic evidence.

For the requested listening aid, `midi_vocoder --gate-midi` preserves normal
MIDI releases and forces output to zero whenever no selected MIDI note is
active, including queued overlap-add tails. Two-ms fades stay entirely inside
active-note intervals. It rejects combination with `--legato`. This is a host
audition option, not a change to the phone's default Harmony behavior. Its
stream test first demonstrates audible tails without the gate, then requires
exact zero during every rest and audible output during active notes.

The final pair uses the same Hide and Seek MIDI seconds 0..30 and Si Veo a Tu
Mamá vocal seconds 100..130 as before, with no vocal loops/splices/resampling.
The previous `67205e8` DSP was rebuilt with the same gate renderer, then all
manifests and locks were restored to `47cd58c`. Both gate-interval CSVs compare
identical. About 7.48 seconds of the 30.046-second files are MIDI-rest silence,
including the drained tail. Matched-level 192 kbps mono MP3s are 722,904 bytes
each under `audio-lab-results/harmony-warble-2026-11-13/`; unmatched WAVs and
exact source pins remain in `gated-previous/` and `gated-new/`.

Validation: 59 DSP tests, 156 host tests, strict host Clippy and 20 Cortex-M7
guest parity cases pass; the injected missing frame is detected. The initial
`760f06c` firmware exceeded flash by 64 bytes. Algebraically simplifying the
peak-height calculation in `47cd58c` restores a successful pinned release
build, with its final flash load ending at `0x0801FF94` (**108 bytes spare**).
The phone has not been flashed; physical timing and listening acceptance
remain unverified.

### Remaining roughness around 24 seconds

The bass-range experimental pin was `bc67e84c48952a718823d032554617ab1e5be874`.
Its bass-range correction removes an unintended hard-coded 80 Hz period-search
floor: the configured lower bound can now reach 50 Hz. The public streaming
test uses a known 73.6 Hz rich vocal with a held 220 Hz target and an independent
Fourier measurement, including the unshifted source as a negative control.
Target-grid energy increases from 4.280% at `47cd58c` to 97.292%. The DSP unit
test also covers bass pitches at both recording and device sample clocks, and
the ARM replay adds `harmony-bass-73` as case 21.

For the actual recording's input interval 23.82..24.15 seconds, the former pin
rejects 49 of 57 windows and identifies the remaining windows near 109 Hz.
The bass fix identifies all 57 near 73.26..73.72 Hz. **This does not resolve
the listening complaint**: the user still hears roughness with both one F4
voice and the complete MIDI chord, while the dry source does not share it.
The matched four-second MP3s remain in the ignored
`audio-lab-results/harmony-24s-2026-11-13/` directory, about 98 KB each.

A narrower, pitch-dependent formant-envelope trial passed a synthetic vowel
resonance check but also failed the user's listening test. It was backed out;
its patch and renders are retained locally. A separate trace now appends
`phase_refined_hz` and `peak_harmonic`: in the same interval, the strongest-bin
refinement ranges from 71.68 to 75.25 Hz despite the steadier period estimate.
This is a possible contributor, not a proven perceptual diagnosis.

The explicitly ignored regression
`overlapping_upper_harmonics_do_not_wobble_a_low_voices_target` records another
unresolved limitation. Its known 75 Hz source crossfades harmonic 9 and 10 at
2 Hz, while MIDI holds 350 Hz. Independent projection permits the legitimate
modulation sidebands: the source control has effectively zero off-grid energy,
but current Harmony has 5.647%, exceeding the 5% bound. Skipping the refinement
in this low register still leaves 5.159%, so that trial was also rejected.
Run this known-failing reproduction explicitly:

```sh
cargo test --offline --locked --manifest-path tools/audio-lab/Cargo.toml \
  --target "$LAB_HOST" --test harmony overlapping_upper -- --ignored --nocapture
```

For further listening isolation, `midi_vocoder --mode harmony --voiced-only`
keeps the production DSP state advancing but omits synthesis frames whose
2048-sample period estimate is absent. This host-only diagnostic removes
consonants too; it is not a device fix. The frozen baseline is unaffected.
`harmony-pitch-routing.csv` records input-frame end times, pitch and whether
a frame was muted; those times precede the buffered audible output. Keep
`--gate-midi` enabled for the requested exact silence during MIDI rests.
`--mode dry` provides a source control through the same replay path.

The validated bass pin has 60 DSP tests, 157 passing host tests plus the one
explicitly ignored unresolved reproduction, and 21 bit-exact Cortex-M7 guest
cases with missing-frame fault detection. The Git-pinned release fits with
100 bytes of flash remaining. Work stays on `clankers-experiments`; main and
the physical phone are unchanged, and the harmony quality issue remains open.

### Continuous longer-window and independent-reference trials

The longer-window trial pin was `ddb95713b353942e37bf9431518fca713bb8cfeb`. Harmony's
kernel now supports a generic FFT window; the production entry point still
selects 1024 samples. The existing 1024-point recording render compares
byte-for-byte identical with `bc67e84`. No longer window is enabled on the phone.

`midi_vocoder --mode harmony --long-harmony-window` selects the same kernel at
2048 points in the desktop lab, preserving the 256-sample hop, 2048-sample
period history and physical envelope-smoothing bandwidth. A private OLA buffer
normalizes the additional overlap; an impulse test verifies unity gain and
exactly 1024 extra samples of delay. The audition compensates that delay
offline before applying the strict MIDI-rest mask. It retains unpitched audio
and rejects combination with `--voiced-only`.

The known overlapping-harmonic fixture improves from 5.647% off-grid energy
at 1024 points to approximately 0.005% at 2048, including legitimate modulation
sidebands. The new long-window regression permits at most 0.5%. Nevertheless,
the user still hears the real passage as bad. **This trial is not an accepted
sound-quality fix.** Both matched four-second MP3s remain locally as
`window-before.mp3` and `window-after.mp3`.

The renderer also exports `harmony-targets.csv`: input-frame end timestamps
and all eight MIDI frequency/gain pairs, directly from the same VoiceManager.
The separate Rust desktop tool uses these targets and the existing MIDI-rest
mask with [world-rs](https://github.com/JamesFysh/world-rs), a Rust port of
[WORLD](https://github.com/mmorise/World). It performs independent DIO/StoneMask
pitch analysis, CheapTrick envelope analysis and D4C noise analysis, then
resynthesizes each active MIDI voice. Its dependencies are isolated from the
audio-lab/firmware lock-parity test and never linked into the phone.

```sh
CARGO_TARGET_DIR="$PWD/target" CARGO_INCREMENTAL=0 cargo run --offline --release --locked \
  --manifest-path tools/harmony-reference/Cargo.toml --target "$LAB_HOST" -- \
  INPUT.wav HARMONY_TARGETS.csv MIDI_GATE_INTERVALS.csv 20 8 NEW_OUTPUT_DIRECTORY
```

The reference keeps the native recording rate and unvoiced synthesis. It
retains an original-pitch resynthesis control and a source-F0 trace alongside
the MIDI chord output. The known-note test independently measures the requested
220 Hz line and rejects unchanged-source and subharmonic alternatives. It
does not equate a passing numerical test with natural vocal tone.

For input seconds 23.82..24.15, the reference identifies 66/67 frames near
213.62..225.90 Hz, while our tracker finds about 73 Hz. This disagreement is
not annotated ground truth: a subharmonic interpretation, vocal layering or
analysis error remains possible. The user's reference verdict is **different,
but still bad**; the remaining perceptual problem needs clarification before
selecting another production change. The eight-second analysis uses song
seconds 20..28, and the 98 KB reference MP3 crops its middle four seconds,
corresponding to the same 22..26 passage. No voice frames are muted to hide
roughness; the requested MIDI-rest silence remains exact in the WAV output.

Validation for the current pin: 60 DSP tests plus 12 doctests, 159 passing lab
tests plus the explicitly ignored 1024-point overlap reproduction, the separate
WORLD known-note test, strict host Clippy and 21 Cortex-M7 parity cases with
lost-frame detection. The Git-pinned firmware fits with **84 bytes spare**.
These desktop trials have not been flashed or accepted as a harmony fix.

### Tracking substitution, waveform shifting, and fixed-carrier controls

The user clarified that the independent WORLD reference still **wavers or
warbles**, rather than merely sounding different in tone. A subsequent local
trial fed WORLD's source-F0 contour through the ordinary 1024-point harmony
shifter, on the same single held F4 note. The user heard about the same wavering.
That trial's external-pitch API and host option were backed out; patches,
CSV and matched `register-before.mp3`/`register-after.mp3` remain in the local
results directory. The 73-versus-220 Hz disagreement alone is not a sufficient
explanation or fix for this complaint.

The independent Rust reference tool now accepts `--psola` to compare
pitch-synchronous waveform overlap-add with the FFT shifter. It correlates
adjacent waveform cycles using DIO/StoneMask's period guide, places Hann-tapered
grains at the requested MIDI periods, and preserves unvoiced input through a
10 ms routing fade. It is an allocating desktop prototype, not an embedded
backend or a production option. The same MIDI-rest mask remains mandatory for
these listening controls. Its synthetic 220 Hz source has 5 Hz vibrato at
60 cents depth: held targets at 174.614 and 350 Hz stay within 0.916 and
0.866 cents, respectively, using an independent output pitch measurement.
Another test requires exact unvoiced preservation and silence without MIDI.
All three reference-tool tests and strict Clippy pass.

The real waveform trial also fails the user's listening test. Its matched
single-note MP3 is `psola-after.mp3`; the source, default harmony and waveform
spectrograms are retained as `source-spectrum.png`, `current-spectrum.png`
and `psola-spectrum.png`. Passing the synthetic pitch check does not establish
natural tone or resolved modulation in this stem recording.

The next controls use the existing MIDI carrier alone and the same carrier
through the fully wet current vocoder. They do not use source-pitch tracking
or waveform pitch shifting. `--gate-midi` now also masks the exported carrier
audio, and the renderer checks exact rest silence in all three streams.
The level-matched mono 44.1 kHz MP3s `carrier-control.mp3` and
`vocoder-control.mp3` compare whether the reported wavering follows the vocal
envelope even with a fixed MIDI carrier. They are diagnostic controls, not
announced harmony fixes. Firmware and its DSP pin remain unchanged.

### Continuity correction: measured and partially accepted

The continuity correction started at `dd5d4cd9ebfc176bbb6a964951b18da45a3d84cc`. A known fully
voiced source slides from 200 to 300 Hz in 80 ms while MIDI holds 350 Hz.
The former shifter's worst output error is 33.13 cents; the new output stays
within 0.37 cents in independent rolling-window pitch measurements. The
period window can lag or reject rapid movement, so Harmony now uses the last
instantaneous register to interpret current spectral phase. A valid complete
period still identifies large register changes. Brief rejected periods can
be recovered only when a strong tonal peak carries over 4% of spectral power,
and cached register information expires after 48 unvoiced hops. Noise is not
automatically treated as a remembered voice. A voice-to-noise test requires
the noise output to match Dry even while that register cache is still alive.

The user's verdict on the same real four-second full-chord passage is **some
improvement, still wavering**. Keep this correction, but do not call the
perceptual problem resolved. `continuity-before.mp3` and `continuity-after.mp3`
are matched by constant RMS gain, retain the exact MIDI-rest mask, and are
about 98 KB each. `continuity-pinned/` records the final Git-pinned render.
The coarse-period CSV does not include the kernel's final phase-based
recovery: its gate column is now called `period_rejection_mute` to make that
distinction explicit.

The first firmware build exceeded flash by 32 bytes. Reducing the quarter-wave
table from 257 to 129 entries with a leading curvature correction retains the
existing <5e-6 sine/cosine error bound and bounded runtime. The final Git-pinned
release fits with **196 bytes spare**. All 60 DSP tests and 12 doctests, 162
host tests and 22 Cortex-M7 parity cases pass; lost-frame injection is caught.
The separate reference tool has three passing tests. The two explicitly
ignored lab reproductions remain documented limitations, not passing checks.

A later analysis-only rumble filter corrected a constructed 220 Hz dominant
voice plus quiet 73.33 Hz component, but a global filter regressed bass and
changing-vowel tests. A conditional retry passed those controls while leaving
the actual recording's bad interval in the low register. Both versions were
rejected and backed out. The mixed-source test is explicitly ignored: the
whole waveform really can repeat at 73.33 Hz, while the application intends
to follow the dominant 220 Hz voice. This needs a source-selection decision,
not an assertion that the mixture has only one physical fundamental.

The user described the vocal-filtered fixed-carrier control as pretty close
to the MIDI. Its full-chord follow-up is `vocoder-chords-22-26.mp3` and the
30-second `vocoder-chords-30s.mp3` (under 1 MB). These use the existing Vocode
profile with no added natural voice; they do not replace Harmony or establish
that its remaining wavering is fixed. All work stays on the experimental
branch; no phone has been flashed and main remains unchanged.

An additional host option, `--source-floor HZ` (50..500, Harmony/PitchControl
only), forwards the existing `config.min_frequency` to both comparison
kernels. It is a per-audition range restriction, not an audible high-pass
filter or a firmware-default change. A positive control shows that a 150 Hz
floor resolves the constructed dominant-voice fixture near 220 Hz while
leaving the unrestricted mixed-source reproduction explicitly unresolved.
On the actual bad interval, the 150 Hz floor yields no accepted coarse period
in all 57 windows; spectral continuation may still supply the kernel's voice.
The matched `range150-before.mp3` / `range150-after.mp3` pair records this
combined continuity/range trial; the user reports **further improvement**.
It must not be described as a robust new register detector.

### Selectable range on the experimental phone firmware

The final DSP pin is `c0546a747e472d6f93bead51c89392d1b58511af`. The encoder
menu now exposes **Voice Range**: **All** = 50 Hz (default), **Mid** = 100 Hz,
and **Hi** = 150 Hz. Custom CC50 values 0/64/127 select the same choices.
The shared configuration helper applies the setting to Harmony, Pitch Ctrl
and Synth+Tune; the audible input is not high-pass filtered. Hi is the range
the user preferred in the real-vocal trial. This records improvement, not
a claim that every audible artifact is eliminated.

Voice Range is appended as saved menu value 23. Frozen 21- and 22-value v2
records retain their existing settings and default to All. Tests exercise
encoder editing, MIDI selection, save/decode/restore, and the actual shared
DSP configuration. A streaming test caught a stale-cache bug when changing
the range live: an excluded 100 Hz source continued being harmonized after
selecting Hi. Cached/phase-refined pitches now respect the configured floor
with a small estimator tolerance, and that test passes.

The added control initially exceeded flash by 160 bytes. A 65-entry
curvature-corrected quarter-wave table keeps the existing <5e-6 trig error
bound and bounded runtime; the final Git-pinned firmware fits with **104 bytes
spare**. Validation: 60 DSP tests plus 12 doctests, 165 host tests, three
independent-reference tests, strict host Clippy, and 23 Cortex-M7 parity cases
including the high-range fixture. Lost-frame injection remains detected.
The two explicitly ignored reproductions remain unresolved limitations.

`final-hi-pinned/` records the final 30-second render with source floor 150 Hz,
normal MIDI releases and strict rest silence. `hide-seek-before.mp3` and
`hide-seek-after-hi.mp3` are constant-gain level-matched mono 44.1 kHz,
192 kbps MP3s, 722,904 bytes each. Before is the retained earlier harmony
render; after combines continuity tracking with Hi range. Both use MIDI-only
harmonies (original lead gain zero). The voice and MIDI remain the same real
Si Veo a Tu Mamá / Hide and Seek fixture. No board has been flashed; physical
timing and live microphone listening remain unverified.

### December listening revision on `clankers-experiments`

Before the channel vocoder, firmware, the audio lab, the ARM guest and the reference tool resolved
DSP `2b68b77`. The comparison for this revision used the DSP on firmware
`main` (`cbae532`), distinct from the lab's earlier frozen `4cf708a` control.

Streaming harmony now distributes vocal energy between neighboring MIDI
harmonics, advances their phases at the requested note and shares the upper
consonant band across voices. It keeps the 1024-sample window and 256-sample
hop. A wrong low period no longer multiplies the shift of an entire vowel.
The standalone period estimator can still choose 73 Hz for a 220 Hz source
with quiet leakage at one third of that frequency. The ignored diagnostic
records this ambiguity. The active output test checks the 350 Hz target,
its vowel band and the unwanted 3150 Hz whistle directly. The earlier
low-voice overlap reproduction now runs in the normal suite.

At `2b68b77`, both keypad and MIDI called `Oscillator::next_carrier`.
Triangle and sine carriers include a 30% phase-locked ramp before mixing
notes. Ordinary instrument oscillators still use `next_value`. The vocoder
uses narrower spectral smoothing and blends in the original upper band
from 2.3 to 3.6 kHz for articulation. At full amount those consonants
follow carrier gain, including mute. At the saved default of 5 the separate
dry path remains audible.

Listening checks used the local real-vocal fixtures at 44.1 kHz and
48,014 Hz. Compare a held F4 with lead muted, then repeat the saved
chord targets with and without the lead. Include the difficult 22–30 s
section and a separate 38–50 s vocal excerpt. For vocoding, compare 220 Hz
triangle and saw carriers plus a three-note chord at equal playback
loudness. Check the default mix as well as fully wet audio. Listen for
note stability, vowel transitions and word endings. A more synthetic solo
tone remains a tradeoff. These are host auditions, with no timing or
listening claim for a physical Seed.

The three-note triangle excerpt measured about 7 LU quieter than the
corresponding main render before loudness matching. Check raw levels when
mixing with instruments. Carrier gain and the existing per-note faders
remain active. The final release image's flash load ends at `0x0801FDE8`
(536 bytes free). The 23 QEMU cases matched their host references and
the injected dropped frame was detected.

## Replay recordings

```sh
cargo run --release --locked --manifest-path tools/audio-lab/Cargo.toml --target "$LAB_HOST" -- render voice.wav processed.wav pitch 0
```

The last two arguments select `pitch`, `dry`, `harmony`, or `vocode`, and key 0–23
(the same ordering as the DSP library). Input must be mono PCM or float WAV at
8,000 through 192,000 Hz. The declared file rate configures the DSP, generated
carriers and output header; no resampling or channel mixing occurs. Output is
mono float WAV at the original rate, with a drained processing tail and the
firmware's final 0.8 peak limiter. File replay tests cover 44,100, 48,000, 48,014
and 96,000 Hz. The embedded path uses 48,187.487 Hz, derived from the pinned
HAL's programmed PLL3/SAI dividers; physical clock measurement remains pending.

For reproducibility the vocoder uses a fixed 220 Hz harmonic carrier; harmony uses
fixed MIDI 57/64 targets (220/329.62756 Hz). This does not reproduce the MIDI parser or live note
changes. Arbitrary recordings get audio/level statistics, **not** an automatic
accuracy grade: grading sung recordings needs intended note/timing annotations.

The regression tests also exercise silence in all four modes, dry-pitch preservation,
buffer wraparound and tail clearing, and detuned-input correction. Negative controls
include an incorrect pitch, NaN, overload, silence, and deliberately omitting one
synthesis frame. The dropped-frame test checks that the hop RMS metric detects the
resulting amplitude dip. These protect against plausible defects rather than just
comparing function return values to themselves.

## Initial measurements, 2026-10-30

DSP revision `ac8cc3582d3f0c0ee53ab0ad9af840e9d80ce6bc`, with the firmware's locked
dependencies and existing default configuration, measured on Apple Silicon:

| Formant setting | Passing | Failing |
| --- | ---: | ---: |
| Off | 202 | 38 |
| Male | 180 | 60 |
| Female | 146 | 94 |
| Total | 528 | 192 |

Some failures are large pitch errors; some have no reliable output-pitch estimate.
Formant reshaping can weaken the fundamental, so an estimator failure is a case to
investigate/listen to, not proof of a specific perceived note. Synthetic tones are
controlled probes, not a representative singing dataset or a percentage score for
the product's musical quality.

Two configuration fields have no observable effect in this probe:
`transition_speed` (default to 1.0) and `pitch_correction_strength` (default to 0.0).
Source review agrees: `calculate_pitch_shift` uses a hardcoded smoothing factor and
does not consume either field. The firmware passes a previous pitch ratio of 1.0
without updating it. Fixing this requires persistent correction state and tests for
note changes/settling time, not more manual adjustment of those configuration fields.

That describes the original baseline. The `clankers` stateful correction update
now connects speed and retains the ratio; both control probes respond. The fresh
default preserves the old fast sound, while lower settings glide. See
[autotune speed verification](autotune-speed.md) for its regression scope and
the remaining formant/estimator limitations.

Another mismatch was preserved for the original baseline: the DSP's default sample
rate is 48,000 Hz while the device constant is 48,014.312 Hz. This is only about half
a cent and cannot explain the large failures. The November audit removes that
mismatch in the shared firmware configuration.

## Performance and hardware testing

CSV host p95/max timings measure a DSP hop, including its buffer copies and
overlap-add bookkeeping.
They can help compare versions on the same host/build configuration. They cannot
predict Cortex-M7 cycles, interrupt deadlines or physical round-trip latency.

The configured two-sample DMA block arrives every approximately 41.50 microseconds;
a 256-sample FFT hop arrives every approximately 5.31 milliseconds. The FFT task
must finish with room for higher-priority audio interrupts. An average faster than
real time is insufficient; worst-case duration, scheduling delay and missed hops
matter. The next on-device instrument should record DWT cycle high-water marks,
deadline misses, failed task spawns and I/O errors, reporting counters outside the
audio interrupt. Use the actual configured CPU clock to convert cycles to time.

Hardware-in-the-loop can automate the remaining feedback: an audio interface plays
the same fixture into the Daisy and records its output; a MIDI connection supplies
repeatable note/control bursts. Correlating a marker estimates round-trip latency;
the same pitch, level and dropout metrics grade the recording. This still needs
the physical board and a known wiring/interface setup, but it can run hundreds of
settings unattended once connected. No device was flashed as part of this change.

Full board emulation is not a shortcut to those measurements. QEMU's documented
[STM32 models](https://www.qemu.org/docs/master/system/arm/stm32.html) do not include
the H750 and list DMA and I2S among missing devices. A CPU emulator can exercise
some ARM code, but a Daisy model would additionally need its clocks, SAI/DMA,
codec, external memory and timing behavior. Even functional peripheral emulation
would need validation before making performance claims.

There is now an [ARM execution layer](arm-emulation.md): a Rust command builds a
`no_std` Cortex-M7 guest, executes it in QEMU, compares its output samples against
the host, and verifies that an injected lost frame is caught. It requires no
physical board. It does not yet boot the complete production firmware or model
the STM32's audio peripherals. The guide describes the remaining virtual-Daisy work.

The next useful work is to add annotated real singing, vibrato/slides, consonants,
noise and note transitions; fix the exposed failures one at a time; then optimize
against both these quality checks and on-device deadline measurements. Keep short
listening comparisons for timbre and musical feel, which these numeric criteria
cannot fully assess.
