# ATLAS Creator — Suno authenticated personal library
Scope: reuse the existing atlas-creator Edge Function and creatorApi client. No new backend, database, module, or deployment. Account-specific reference: https://platform.suno.com/reference (as supplied by owner, 2026-12-18).

Supported provider calls (not generation): GET /v0/account/usage, GET /v0/audio/{id}, GET /v0/audio/{id}/lyrics-alignment. Metadata is not an audio file. Alignment may initiate processing and is only requested by explicit UI action. No stream/download/upload/generation, autoplay, automatic polling, or new subscription. External song links are visible only in authorized ATLAS session and may be link-accessible outside ATLAS; do not publish or distribute.

Single-account pilot, configured server-side only (default disabled):
- SUNO_API_KEY: developer credential for the intended account, stored only as an Edge secret.
- ATLAS_SUNO_OWNER_USER_ID and ATLAS_SUNO_ORG_ID: authenticated existing ATLAS identity and organization UUIDs.
- ATLAS_SUNO_CLIP_IDS: comma-separated explicit allowlist of verified owned clip IDs, maximum 50, empty allows usage only.
No values in repository, browser, logs, or build-time VITE environment. Never paste credentials in chat. No asset rows are fabricated for external clips. UI uses the ATLAS Creator session, owner + org binding and existing Creator permissions; provider operations require a completed existing audit write. The service reports unavailable without leaking provider response/error. All requests are explicit and outbound base URL is fixed.

Verification gate: run focused Node and browser-oriented integration tests, actual exact-SHA CI, independently verify tenant binding and confirm developer credentials and entitlement in a private environment. Use one already-existing verified clip for the first metadata lookup. Verify no unauthorized requests, no credits consumed, and no changed visibility. Alignment is optional and never preloaded. Do not claim live playback or production readiness absent real E2E evidence. Music and Personal Voice can reuse creatorApi; their public player/recordings are unchanged.
