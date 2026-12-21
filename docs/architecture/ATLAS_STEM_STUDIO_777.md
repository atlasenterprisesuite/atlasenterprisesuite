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

## Native semantic separation candidate — follow-up
Parent: ff897af18e9a9fbc7e5e8ca43bfad06d811c6626. CI at parent: 7/11 passed; four failures (Consensus, Ride, Hospitality, and Build readiness) all reproduced the same Local DJ disclosure assertion; two new Stem Studio UI tests passed in CI. The copy now scopes the original non-export disclosure to the DJ mixer while acknowledging WAV/MIDI export in the experimental modes. No test was deleted or relaxed.

Existing Creator Native directory reused: services/creator-native/semantic_stems.py. Standalone operator-only local CLI; no HTTP endpoint, provider, account credential, infrastructure or model installer. It accepts a locally authorized 44.1 kHz stereo PCM16 WAV up to 5 minutes, one explicitly approved Demucs checkpoint in a dedicated local repo, SHA-256, approved license/provenance record and exact operator-approved runtime version. It invokes Demucs in CPU local-repo mode, never calls the remote/default model path. Requires a trusted model source and an independently offline operating environment; the manifest is an owner attestation, not proof of provenance nor a sandbox for untrusted PyTorch files. Validate checkpoint license separately from the code. Never load unknown checkpoints.

Outputs: vocals.wav (all vocals), no_vocals.wav (accompaniment), evidence.json (local content hashes, sample counts, runtime and model metadata). Stems require manual acoustic review; neither output is certified merely by valid WAV structure. Existing local DJ/Stem Studio file inputs can preview or transcribe exported local files after authorized processing. No semantic button claims the runtime is available.

Operator invocation once approved model/runtime are provisioned:
```shell
python services/creator-native/semantic_stems.py original.wav --repo approved-model-folder --manifest reviewed-model.json --output separated --authorized-audio --offline-environment
```
The model manifest fields: engine=demucs, runtime_version (exact version), signature (eight hex characters), weight_file (matching signature and eight-character hash suffix .th), sha256 (full verified hash), license (approved SPDX identifier), source (HTTPS provenance), owner_approved=true. No actual weights or license approval were fabricated. This adapter rejects missing/mismatched metadata, unknown licenses, extra model files, invalid WAVs, runtime mismatch, timeout, incomplete outputs and existing destination. Output file integrity verified, receipt status outputs_unreviewed.

Local tests: 10/10 Python (fixture runner override tests orchestration and known PCM bytes, NOT real inference); retained browser DSP 8/8 native Node. Actual runtime readiness: demucs_runtime_unavailable. Model file scan found no weights. No dependency or model downloads attempted under existing restricted network; no spending or Suno calls. Candidate source: https://github.com/facebookresearch/demucs/blob/main/README.md ; local model repo https://github.com/facebookresearch/demucs/blob/main/demucs/pretrained.py. For lead-only removal, investigate independently licensed UVR karaoke models (https://github.com/Anjok07/ultimatevocalremovergui/blob/master/docs/COMMAND_LINE.md); no karaoke model reviewed or installed. Demucs does not certify backing-vocal preservation.

P0 remains: provision reviewed runtime and weights in authorized isolated offline device; actual model inference with known separate sources, quantitative cross-talk/reconstruction and acoustic checks; original authorized song and lead-vs-backing proof; exact HEAD CI, Safari/iPhone and Chrome E2E. Do not advance library/player or deploy before the separation scope is certified.

## Reference quality gate — follow-up
Parent ac042f510fe272d9732264949acf7b5880a8a4f3 had exact-SHA 11/11 CI successful, still draft. Added services/creator-native/stem_quality.py, using only Python standard library and the existing native WAV validator. No dependencies or new routes. Local test run: 17/17 passing (10 previous adapter tests + 7 new reference quality tests).
The evaluator accepts five time-aligned 44.1 kHz stereo PCM16 WAV files: input mixture, known vocal reference, known accompaniment reference, estimated vocals, estimated accompaniment. Limits evaluation to 30 seconds, rejects silent references, wrong durations, changed hashes and reference mixture reconstruction error above -60 dB. Reports capped uncentered SI-SDR improvements relative to the input mixture (minimum initial test threshold +3 dB per source), output reconstruction error relative to input (at most -20 dB), exact input hashes and a finite JSON receipt. These are preliminary fixture thresholds, not perceptual standards or proof of a successful real-song product.

```shell
python services/creator-native/stem_quality.py mix.wav reference-vocal.wav reference-accompaniment.wav estimated-vocal.wav estimated-accompaniment.wav
```

Independent original synthetic tone sources: reconstruction of known sources passes; copying the mixture into both stems fails; swapping both sources fails even with exact reconstruction. Silence and malformed/misaligned references fail. No real inference ran: Demucs, torch, torchaudio, ONNX runtime and approved checkpoint unavailable in environment. Original song not located in available saved files; no Suno credits used, no extraction from Spotify, no procurement. Evaluator is a required reference gate, not a substitute for actual neural inference or a lead/coros listening evaluation. For real songs without ground truth, a manual acoustic comparison and explicitly labeled model outputs remain indispensable. Keep library/player scope closed and no deployment.

## Reference-conditioned inference — local alternative
Parent e7dba34e95edce955056ae6472b12d624ad28840 was 11/11 exact-SHA CI successful and draft. The optional NumPy runtime is available locally (2.3.5); Demucs/Torch/approved weights still absent. Added reference_separator.py within the existing Creator Native directory. No packages installed, no external model, network, cloud, Spotify or Suno calls, no new service or route.

Unlike the earlier fixture adapter, this performs actual inference: learn labelled nonnegative spectral prototypes from independently supplied isolated reference samples; solve activations for a new mix with a fixed dictionary and apply complementary spectral masks. Reconstruct and PCM-quantize the vocal estimate and exact residual; reject overflow. This is supervised reference-conditioned approximation, not general semantic or neural vocal extraction. Original implementation uses NumPy only, not copied model code. Method background: https://www.jjburred.com/research/pdf/Jaureguiberry_icassp2011.pdf (spectral dictionaries for supervised separation); our solver is a simpler fixed-prototype magnitude fit, not that paper's adaptive method.

Operator CLI (only with rights to all three files):
```shell
python services/creator-native/reference_separator.py mixed.wav isolated-vocal-reference.wav isolated-accompaniment-reference.wav output-folder --authorized-audio
```
Inputs stereo PCM16 44.1 kHz; references independently supplied, 10s max each; mix 30s max. Output two WAVs and unreviewed evidence JSON with training/source/output SHA-256 and model fingerprint; no implicit model download. Output names indicate requested roles, not certified source labels. The existing native DJ/Stem Studio may preview these authorized local WAVs. No automatic neural button or production support is claimed.

Tests local: 24/24 Python (17 existing + 7 new). Optional NumPy inference tests skip with explicit reason when NumPy is unavailable; the standard-library gates run independently. TDD red shown before implementation. Held-out one-second stereo mixture with both sources centered and overlapping frequency content (separate 0.6s synthetic training examples, different phases/envelopes) ran actual spectral inference and independent quality evaluation:
- vocal-like harmonic source SI-SDR improvement +13.3097737695 dB, accompaniment +13.1860465449 dB
- exact additive PCM reconstruction (reported floor -100 dB)
- model SHA-256 ffd886a0d137baa2a40834fb75621b1a0d7d34e03c1f4140e9e1e3d5de810c12
- vocals.wav b5cc4f201f449067e72cecafc9b4b191b5c67b9018617e48d85102a0cc8c361e
- no_vocals.wav f1554c98b1aa91c2e6ff51ed1f19ded4abe0a240ec3f49dddd212b722aa2984e
Wrong reference labels fail independent quality gate. Repeated outputs deterministic in tested local runtime. No actual singing or song processed, no generalization established. Hashes describe a single local run; floating point results may differ on other platforms. Initial quality thresholds unchanged.

P0: real-recording inference and manual review, general neural model/runtime with approved weights, lead-vs-backing discrimination and full-song support, device E2E, exact-SHA CI. No library/player work or deployment until separation acceptance met.
