# ATLAS Personal Intelligence — Backend Recovery Checkpoint

Date: 2026-11-30
Branch: `chore/personal-intelligence-backend-recovery-20261130`

## Scope

This checkpoint continues ATLAS OS Personal Intelligence Framework without changing production.

## Verified repository authority

Canonical repository: `atlasenterprisesuite/atlasenterprisesuite`.

The repository currently identifies Supabase project `ggmanzcgtlrvqfoccgsh` as the authoritative `atlas-core` backend/control plane and Cloudflare as the primary public edge target.

## Connected Supabase evidence

The Supabase connector available to this session currently exposes only:

- `erazovaukayfbrkyzqsw` — `Atlas-core`, ACTIVE_HEALTHY
- `drvfsodgmhefjxthkxhi` — `supabase-coffee-door`, INACTIVE

The authoritative project `ggmanzcgtlrvqfoccgsh` is not visible through that connected organization.

### Fail-closed decision

Do **not** repoint ATLAS to `erazovaukayfbrkyzqsw`.

The visible `erazov...` project was inspected read-only and currently contains conversation-oriented tables and `summarize-thread`; that is not sufficient evidence that it is the enterprise production backend.

## PowerShell recovery probe

Run:

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\personal-intelligence\diagnose-canonical-backend.ps1
```

The script is diagnostic only. It checks:

- Supabase CLI availability
- projects visible to the authenticated Supabase CLI session
- whether `ggmanzcgtlrvqfoccgsh` is visible
- current local Git branch/SHA
- public-health endpoint reachability

It does not link a project, apply migrations, deploy functions, alter database state, or request secret-class credentials.

## Exit states

- `READY_FOR_READ_ONLY_CANONICAL_AUDIT`: canonical project is visible; continue with read-only migration/RLS/Auth/Edge Function audit.
- `P0_BLOCKED / CANONICAL_SUPABASE_PROJECT_NOT_VISIBLE`: reauthorize the correct Supabase account/organization before continuing.
- `P0_BLOCKED / SUPABASE_CLI_UNAVAILABLE`: restore CLI availability first.

## Next gate

Only after canonical-project visibility is restored:

1. inspect migration history and schema drift;
2. inspect RLS/RBAC/Auth and security advisors;
3. compare deployed Edge Functions against repository source;
4. verify OpenAI server-side secret readiness without exposing keys;
5. run exact-SHA CI and E2E;
6. deploy through the existing Cloudflare production path only after all P0 gates pass.
