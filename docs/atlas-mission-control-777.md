# Mission Control 777 — read-only candidate

## Provenance
Reference: Bennettxai/FounderOS, main commit 48d648abfb31d67746a623eed198b1d394318f46, LICENSE blob 57bc88a15a0ee8266c259b2667e64608d3f7e292 (Apache-2.0). NOTICE identifies BusinessOS/MIOSA and FounderOS contributors. The design here is independently authored: no FounderOS source, artwork, branding, agents, desktop runtime or services imported.

ATLAS parent commit: 2dec250d21fc7b9f24384cf6814eecffcfda25d8 (draft PR #1190). GitHub connector returned 13 successful pull-request workflows for that parent; those results do not certify this new candidate.

## Scope
One panel inside the authenticated executive dashboard. It reuses atlasSession, analytics.read and execution.read checks, the existing atlas-execution get_state read operation and existing Knowledge Atlas memory-stats read operation. Task/evidence scope and permissions are checked before and after reading; snapshots expire after 60s and clear on session/storage/visibility changes. Evidence is displayed as recorded; no independent CI certification is inferred. Existing execution backend enforces organization and operation permission. There are no new backend resources, schema changes, dependencies, external provider probes or execution actions.

AURA is represented as a coordination-layer link, not verified agent liveness; map nodes represent actual returned task modules, not agent identities. Windows are selectable and expandable, not native movable desktop windows. A user must supply a workflow ID they are authorized to read. No automatic discovery or polling. Missing memory or live CI evidence is never replaced with sample data.

## Verification
Local Node 24: 13/13 focused tests with synthetic in-memory dependencies, exercising scope, deny, revocation, cancellation and recorded states. No authenticated live records were requested. Full checkout locally blocked by TLS trust error; no TLS bypass. Whole-repo typecheck, browser accessibility/layout testing, backend two-tenant RLS/revocation proof, authoritative agent roster/liveness and exact-SHA CI read integration are not certified yet. Production deployment and merge must remain blocked. The existing draft PR CI must be rerun for the new exact commit before any promotion.
