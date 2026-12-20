# ATLAS Music 777 — Local step sequencer

Extends PR #1119's authenticated /studio/mix route and existing Creator audio directory. No new routes, providers, dependencies, backend, credentials, uploads, or cloud storage. Local DJ files remain in the existing mixer; the new mode creates procedural tones, not copyrighted samples. The pattern is ephemeral and reset when leaving the mode.

- Four tracks, 16 steps each, tempo 40–240 BPM, bounded gain, editable/resettable/clearable pattern.
- Web Audio clock with 25 ms lookahead polling and 100 ms scheduling window; no backlog burst after a delayed timer. Audio context starts only after user gesture and pending starts are invalidated on stop/unmount. Hidden pages stop the sequencer.
- Switching the existing DJ page to Remix Studio stops the DJ session and unmounts its Sound Lab; switching back unmounts the sequencer.
- Reference: MDN, https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API/Advanced_techniques ; W3C Web Audio specification, https://www.w3.org/TR/webaudio/.
- Native Node tests: `node --test tests/node/creator-step-sequencer.test.mjs` (5 passed on Node 24.24.0, fake audio graph); React integration tests authored for the existing Vitest suite, not executed locally. No real audible browser verification is implied.
- Not implemented: file sample slicing, time stretching, pitch correction, beat detection/sync, stem separation, export, cloud persistence, AI production or licensing checks. These are separate acceptance items, not represented as working UI controls.
- P0: exact-SHA CI, full typecheck/build/regression, manual responsive and Safari/Chrome audio tests, existing draft PR conflict resolution and release review. No production release until all P0 pass.
