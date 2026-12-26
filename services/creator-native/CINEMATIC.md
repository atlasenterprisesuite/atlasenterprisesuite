# ATLAS Creative OS — offline cinematic increment (777)

This is a bounded, local, single-user extension of the existing Native Composer.
It imports its binary resolver and adds no HTTP route, provider, workflow,
database, dependency install, or job scheduler. The existing narrated composer is
unchanged. The demo is original geometry and silent; it does not import external media.

## Run and reproduce (Linux/macOS, Python 3.11+, Blender/Cycles, FFmpeg and FFprobe)
From repository root, use a new absolute private directory on a local filesystem:

```sh
cd services/creator-native
python3 -m unittest -v test_cinematic test_app
python3 cinematic.py "$PWD/cinematic-proof" --frames 24 --stop-after 8
python3 cinematic.py "$PWD/cinematic-proof" --frames 24
```

The first command renders frames 1–8; the second validates their SHA-256 and
renders 9–24. The checkpoint binds source hash, Blender version and frame
configuration. A local OS lock serializes the same job directory. A mismatched
identity, missing/changed verified frame or orphan frame fails closed. A crash
between PNG promotion and checkpoint promotion can leave an orphan; use a new
private job directory rather than trusting that frame. No cross-host recovery
or recovery from power loss is certified. The final video is verified via
decoded frame count, codec, dimensions, rate, pixel format and full decode;
its checksum and all PNG checksums are emitted in evidence.json. Source/raster
hashes may vary across Blender builds and hardware. Do not claim bitwise
reproducibility across environments.

Original scene: reflective floor, three metal spheres, fixed-step gravity and
floor restitution, moving camera, three area lights. 480x270, CPU Cycles,
24fps, 1–96 frames, no audio. No scientific accuracy or photorealism claim.
Denoising is disabled because Blender 4.3.2 in the local environment was built
without OpenImageDenoise; sample noise is visible. Windows is not supported by
the UNIX file-lock implementation.

## Inspection and release gates (2026-12-25)
- Creative OS #947, parent HEAD 3bf865c51cbf0181bb84a21077aac78f2628a749:
  Native Composer FFmpeg/FFprobe/TTS and Final Cut export exist; 14/14 reported
  prior workflows passed. No Blender path in the inspected inventory.
- Perception #1068, HEAD 1cd9a10ee5b67429c6d29105c9495dff900d55ec:
  voice governance and video API; 11/11 reported workflows passed. The new QC
  is technical frame integrity, not semantic Perception analysis.
- Runner #1186, HEAD e73c0135166a3b395e8c070537936b9165ab5874:
  existing exact-SHA ledger and allowlisted validation queue; 7/8 reported
  workflows passed, production readiness failed. Do not add a second runner.
  Frame checkpoint is local job data, not a queue or runner replacement.
- Music #1119, HEAD c518d90c80a978cb7ff50086a76e512ac47fd997:
  local sound, stem tools, sequencer; 11/11 reported workflows passed.
  No new music or provider invocation.
- Foundation #974, HEAD 73b40e55d559fc666e2b1c7439914b45f41d9d80:
  7/9 reported workflows passed; production readiness and isolated PostgreSQL
  failed. Keep production disabled. These are historical snapshots for the
  specific inspected HEADs, not evidence for this increment.

## Actual local evidence
The four new tests passed; existing HTTP tests (2) and existing composer
non-render tests (3) passed. The existing narrated render test was blocked
by missing espeak (9 passed, 1 error). Blender 4.3.2 rendered 8 frames, exited
normally, resumed 16 frames in a fresh process, and FFmpeg 7.1.6 encoded
24 distinct frames into a one-second MP4. All 24 frame hashes, source hash,
video checksum and full decode were checked. First two attempts failed due
to Blender script import path and unavailable denoiser; corrected locally.
See docs/governance/evidence/cinematic-2026-12-25.json and corresponding MP4.

P0 NO-GO: no production/native service or tenant integration verified,
no live Persistent Runner dispatch, no semantic frame assessment, no full
repository checkout (Git TLS failure), no exact-candidate CI at recording
time. No merge/deploy/production authorization. No provider charge or
additional infrastructure used for the local render. Existing workflow
billing/quotas and independent review are not certified.
