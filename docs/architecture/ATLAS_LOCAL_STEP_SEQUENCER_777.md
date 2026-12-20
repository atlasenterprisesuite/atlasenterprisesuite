# ATLAS Music 777 — Local step sequencer

Extends PR #1119's authenticated /studio/mix route and existing Creator audio directory. No new routes, providers, dependencies, backend, credentials, uploads, or cloud storage. Local DJ files remain in the existing mixer; the new mode creates procedural tones, not copyrighted samples. The pattern is ephemeral and reset when leaving the mode.

- Four tracks, 16 steps each, tempo 40–240 BPM, bounded gain, editable/resettable/clearable pattern.
- Web Audio clock with 25 ms lookahead polling and 100 ms scheduling window; no backlog burst after a delayed timer. Audio context starts only after user gesture and pending starts are invalidated on stop/unmount. Hidden pages stop the sequencer.
- Switching the existing DJ page to Remix Studio stops the DJ session and unmounts its Sound Lab; switching back unmounts the sequencer.
- Reference: MDN, https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API/Advanced_techniques ; W3C Web Audio specification, https://www.w3.org/TR/webaudio/.
- Native Node tests: `node --test tests/node/creator-step-sequencer.test.mjs` (5 passed on Node 24.24.0, fake audio graph); React integration tests authored for the existing Vitest suite, not executed locally. No real audible browser verification is implied.
- Not implemented: file sample slicing, time stretching, pitch correction, beat detection/sync, stem separation, export, cloud persistence, AI production or licensing checks. These are separate acceptance items, not represented as working UI controls.
- P0: exact-SHA CI, full typecheck/build/regression, manual responsive and Safari/Chrome audio tests, existing draft PR conflict resolution and release review. No production release until all P0 pass.

## Original instrumental export — 2026-12-20

The existing Remix Studio can render the current rhythm plus a procedural E-minor harmonic arrangement (4, 8 or 16 bars, 40–240 BPM). The live Web Audio synthesizer and local PCM encoder share percussion voice parameters. The export is mono signed PCM16 WAV at 44.1 kHz (up to 96.25 seconds); it is not a vocal/AI generator or a recording of the live loop. Render is explicit, single-flight, cancellable on unmount, and yields between batches. Download is a user action through a revocable Blob URL. No server routes, API credentials, upload, providers, external credits, new dependencies or persistent account data. Creator's existing authenticated route remains unchanged; creatorApi.ts is deliberately not invoked for a local-only export.

Research: MDN OfflineAudioContext (https://developer.mozilla.org/en-US/docs/Web/API/OfflineAudioContext/startRendering); Tone.js MIT license (https://github.com/Tonejs/Tone.js/blob/dev/LICENSE.md) is an optional future dependency, not installed; AudioCraft model weights are CC BY-NC 4.0 (https://github.com/facebookresearch/audiocraft/blob/main/LICENSE_weights), not included or approved for commercial production. Native PCM rendering avoids relying on OfflineAudioContext for file export.

Tests: Node 24.24.0, `node --test tests/node/creator-step-sequencer.test.mjs tests/node/creator-instrumental.test.mjs`: 19 passing (5 existing + 14 new), including real WAV bytes and cancellation. Test coverage is not the original 18-point provider/production acceptance matrix. React integration test authored, full dependency/typecheck/build and browser UI tests remain pending. Chromium wrapper was present but the browser executable was missing in the local environment. No deployment, no external providers invoked. Full CI and manual Safari/iPhone and Chrome verification remain P0.
