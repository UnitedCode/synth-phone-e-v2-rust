# Virtual Daisy

For production firmware connected to the Synthphone carrier, OLED, controls,
MIDI and audio, follow the [complete virtual-device tests](../circuits/virtual-devices.md).
Those tests pin the native Rust SDK independently of this reference submodule.

Virtual Daisy is maintained in [UnitedCode/virtual-daisy](https://github.com/UnitedCode/virtual-daisy).
This project pins v0.2.100 at `tools/virtual-daisy` for the original
Synthphone regression suite. The Rust runner's
`--timing renode` mode matches the tested Synthphone stereo samples, frame
counts, and first and last frame service times on Rev4, Rev5 and Rev7.
Physical-device timing still needs a bench test.

## Replay MIDI settings

With the [standalone Virtual Daisy CLI](https://github.com/UnitedCode/virtual-daisy),
build the release firmware and replay the checked-in MIDI inputs:

```sh
cargo build --release --locked
virtual-daisy emulate --board rev5 --elf target/thumbv7em-none-eabihf/release/app \
  --out audio-lab-results/settings --duration-ms 3000 \
  --instruction-pacing one-cycle --i2c-sink 1:0x3c \
  --serial-in tests/fixtures/virtual-daisy/midi-settings.csv \
  --serial-in-timing immediate --expect-rtt 'settings saved'
```

The fixture changes volume on MIDI CC7, then plays and releases a note.
Reuse the run's `qspi.vdnor` with `--qspi` to test settings on a new boot.

## Check the Rust host

No board, Renode or .NET is required. Build the firmware, then run the finite
audio check on Rev4, Rev5 and Rev7:

```sh
git submodule update --init tools/virtual-daisy
cargo build --release --locked
export VIRTUAL_DAISY_ELF="$PWD/target/thumbv7em-none-eabihf/release/app"
LAB_HOST=$(rustc -vV | sed -n 's/^host: //p')
mkdir -p audio-lab-results
VIRTUAL_DAISY_FIRMWARE="$VIRTUAL_DAISY_ELF" \
VIRTUAL_DAISY_EXPECTED_AUDIO_HZ=48187.487053149 \
VIRTUAL_DAISY_AUDIO_OUT="$PWD/audio-lab-results/daisy-rust" \
cargo test --release --locked --manifest-path tools/virtual-daisy/Cargo.toml \
  --target "$LAB_HOST" --test firmware_audio -- --ignored --nocapture
```

The output folder must be new. It saves the unchanged ELF/hash, input/output
WAVs and board reports. The test supplies a deterministic input recording and
an explicit I²C sink at the display address. It checks both audio channels,
CPU fault flags and SAI FIFO errors; it does not inspect display pixels or play
audio. Set `VIRTUAL_DAISY_AUDIO_BOARD=rev5` to check one board.
The expected rate comes from the pinned HAL's programmed fractional PLL and
matches `src/constants.rs`; the test requires agreement within one ppm.

The reference CI uses a 300-second host watchdog per process and a separate
45-minute job bound. These limits accommodate slower runners; they do not change
virtual duration, emulated clocks or audio/fault assertions. See the SDK's
[reference setup](../tools/virtual-daisy/docs/reference-runner.md) before raising
a local host-time bound.

## Compare with Renode

Use the [capture walkthrough](../tools/virtual-daisy/docs/synthphone.md#compare-audio-with-renode)
to compare the same firmware, board profile and stereo input. It includes
a test WAV generator and a sample-by-sample comparison.

For the startup and fault checks, install the runtime from the
[reference setup](../tools/virtual-daisy/docs/reference-runner.md):

```sh
cargo run --release --locked --manifest-path tools/virtual-daisy/Cargo.toml \
  --target "$LAB_HOST" -- run /path/to/renode-runtime audio-lab-results/daisy --board rev5
```

Use `startup` for the Synthphone startup check or `capture` for an ungraded firmware
capture. The runner loads the supplied ELF; firmware builds remain in this project.

The [parity record](../tools/virtual-daisy/docs/rust-parity.md#renode-timing-profile)
lists the captures and measurements.

See the [standalone firmware testing guide](https://github.com/UnitedCode/virtual-daisy/blob/main/docs/firmware-testing.md),
[pinned Synthphone regression guide](../tools/virtual-daisy/docs/synthphone.md), and
[conformance ledger](../tools/virtual-daisy/docs/conformance.md) for runtime setup,
board profiles, ARM probes, audio checks and remaining hardware gaps.
