# ATLAS STEM STUDIO 777 — experimental local stereo and melody lab

Checkpoint: PR #1119, parent 5b0dbdb0d1cfe57c440ca5aadd83b27155afeeec.
Reuses authenticated /studio/mix, Creator audio folder and existing panel/button styles. No new server route, auth, external provider, dependency, upload, persistent storage, credits or spending. No access to Suno audio.

## Implemented scope
- Stereo center = (L+R)/2 and side residual = (L-R)/2 with inverted right side; exact additive reconstruction before PCM quantization. NOT semantic source identification: center bass/drums/instruments remain, off-center lead may leak, side residual may cancel on mono playback. Neither output is guaranteed vocals or instrumental. Cannot promise lead removal while preserving backing vocals.
- Optional already-isolated mono recording and synthetic stereo demo. Bounded normalized autocorrelation estimates monophonic notes from 80–880 Hz; silence/low periodicity omitted. Short/overlapping/polyphonic notes may be missed or wrong. MIDI is standard type 0 with 120 BPM timebase, not a measured song tempo. WAV guide uses original synthesized tones.
- WAV PCM16 mono/stereo at 22050 Hz; five-minute decoded duration and 30 MB input limit. Browser decoding may allocate data before the post-decode duration check; mobile resource profiling remains P0. Processing yields and supports cancellation; output URLs are revoked on clear/unmount; no autoplay, one preview at a time.
- Explicit authorization checkbox for file processing; synthetic demo needs no external content.

## Open-source candidates (not installed)
- Demucs code MIT: https://github.com/facebookresearch/demucs/blob/main/LICENSE. Semantic vocals/accompaniment needs reviewed model weights, torch/torchaudio and CPU/memory budget; no model acquisition or integration certified. Standard vocals stem includes backing vocals.
- Basic Pitch code Apache-2.0: https://github.com/spotify/basic-pitch. Model/license/runtime review and representative accuracy tests required before adoption. No model downloaded.
- Local environment has Node 24.24.0, FFmpeg, numpy/scipy; no Demucs, torch, torchaudio, ONNX Runtime or librosa. The implemented original DSP requires none of those libraries.

## Evidence
TDD: test initially failed because module missing. Node native tests: 8/8 passed after implementation; verify with node --test tests/node/creator-stem-studio.test.mjs. Synthetic cases include known tones, reconstruction, mono-like inputs, nonfinite data, cancellation, silence, WAV and MIDI format. Four-note synthetic demo (A3 C4 E4 D4) recovered 4/4 with max source reconstruction error 1.4901161193847656e-8 for matched center/anti-phase side sources. FFprobe validated four-second PCM16 WAV mono/stereo 22050 Hz. SHA-256 of local synthetic outputs:
- center.wav 52725b620fb4b6200883ebc29bf100e42e279d7991e192fe879b24fd94cc73b0
- guide.wav fab1bffd8124a85d04279cec250d4dfdf9e1a73f073304f22ec6d22aae55ed9d
- melody.mid 726da7e6c021f99306c3d6df25a1d01cf566925080d443c3d735c0c84c0173ea
- mix.wav f2a38c2d57b9357435697b71c2079af09f72591d4df19893dea0f4d38853f84d
- side.wav 688a91a12592bf06238574a5f121a4906950a43061d907245b755505e7722031

UI tests authored but local dependency tree and browser binary unavailable; exact-SHA CI and manual Safari/iPhone + Chrome audio playback/download remain pending. No authorized original of Tu Mano Me Sostiene available, no real-song separation tested. The draft remains NO-GO for merge/deploy until original PR gates plus these checks pass; semantic separation and lead-only removal are separately blocking full feature acceptance.
