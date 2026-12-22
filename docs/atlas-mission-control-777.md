# Mission Control 777 — read-only candidate

## Provenance
Reference: Bennettxai/FounderOS, main commit 48d648abfb31d67746a623eed198b1d394318f46, LICENSE blob 57bc88a15a0ee8266c259b2667e64608d3f7e292 (Apache-2.0). NOTICE identifies BusinessOS/MIOSA and FounderOS contributors. The design here is independently authored: no FounderOS source, artwork, branding, agents, desktop runtime or services imported.

ATLAS parent commit: 2dec250d21fc7b9f24384cf6814eecffcfda25d8 (draft PR #1190). GitHub connector returned 13 successful pull-request workflows for that parent; those results do not certify this new candidate.

## Scope
One panel inside the authenticated executive dashboard. It reuses atlasSession, analytics.read and execution.read checks, the existing atlas-execution get_state read operation and existing Knowledge Atlas memory-stats read operation. Task/evidence scope and permissions are checked before and after reading; snapshots expire after 60s and clear on session/storage/visibility changes. Evidence is displayed as recorded; no independent CI certification is inferred. Existing execution backend enforces organization and operation permission. There are no new backend resources, schema changes, dependencies, external provider probes or execution actions.

AURA is represented as a coordination-layer link, not verified agent liveness; map nodes represent actual returned task modules, not agent identities. The shared panel supports selection, expansion and bounded movement. A user must supply a workflow ID they are authorized to read. No automatic discovery or polling. Missing memory or live CI evidence is never replaced with sample data.

## Initial verification
Local Node 24: 13/13 focused tests with synthetic in-memory dependencies, exercising scope, deny, revocation, cancellation and recorded states. No authenticated live records were requested. Full checkout locally blocked by TLS trust error; no TLS bypass. Whole-repo typecheck, browser accessibility/layout testing, backend two-tenant RLS/revocation proof, authoritative agent roster/liveness and exact-SHA CI read integration are not certified yet. Production deployment and merge must remain blocked. The existing draft PR CI must be rerun for the new exact commit before any promotion.

## Follow-up verification — 2026-12-21

The parent 886ae5aa5f12a50c5e90816e74a5ad7ca4fe90b1 had 13 successful Actions workflows. Recheck the candidate separately.

- The window moves within the layout using pointer capture or arrow keys. Home and Center reset it.
- Opt-in organization agent snapshots use atlas-local-control agents.list and device.agent.read before and after reading. Only names, IDs, reported status and last-seen timestamps enter the projection. Online requires a nonfuture observation less than 60 seconds old at refresh. There is no continuous presence or workflow assignment claim.
- The execution contract requires matching organization and tenant on workflow, tasks and evidence. Only a canonical repository commit URL in a ci record yields a displayed SHA. Evidence Bridge requires authenticated provenance and freshness. The current execution_evidence schema lacks that provenance. A recorded reference cannot establish a GitHub result.
- Local Node 24 baseline 29 tests. Nine new negative/contract checks failed before implementation. Final 38/38 via node --test tests/node/{atlas-analytics-tenant-contract,atlas-dashboard-registry,mission-control}.test.mjs. Focused strict TypeScript and esbuild bundle passed using existing local dependencies, without a clean full checkout. A temporary jsdom harness exercised synthetic refresh, agents, CI, keyboard, pointer, center, expand, memory and session invalidation. Browser executable missing, layout unverified.
- P0 remains open. The atlas-core branch list reported only main with MIGRATIONS_FAILED despite healthy project status. No production SQL executed. Native Auth, isolated two-tenant RLS, revocation, authenticated CI ingestion, browser E2E, complete build and production version checks still require evidence. No promotion.

Consensus CI job 156606975312 on c8cd11d failed in analytics-dashboard-perspectives because jsdom lacked ResizeObserver. Reproduced locally without a polyfill. The fallback now centers on window resize and removes the listener on unmount. The same DOM harness then passed without ResizeObserver, along with strict focused TypeScript and 38 Node tests. The failed commit cannot certify the fix.

## Browser gate and initial membership read

On ce216ab, an empty shell cache caused the first organization lookup to dispatch a session event during Mission Control refresh. A synthetic local check observed one invalidation before the fix and zero after it. The shell API still emits its change event. Mission Control now reads active membership without populating the shell cache and denies mismatched cached scope.

The existing accessibility workflow runs scripts/verify-mission-control-browser.mjs against its loopback build preview. The script blocks remote requests and uses synthetic responses for membership, permission, tasks, agents, memory and CI references. It checks 320, 768 and 1366 px, anonymous denial, first load, pointer and keyboard movement, permission loss and session invalidation. Require three Chrome PASS lines on the matching run. This test cannot certify live Auth, RLS, deployment or continuous agent presence.

The first browser run (50848765702) waited for a form before authentication. The route guard redirects anonymous users to /identity. The revised test verifies the return URL and absence of the panel before starting a synthetic session. The protected route normally initializes the shell cache before mounting its children, so the empty-cache regression is a component-level test. The existing shell identity test is unchanged.

Read-only catalog check, 2026-12-21: atlas-core reported only main, MIGRATIONS_FAILED. The public table list did not include analytics_source_registry, analytics_metric_definitions, analytics_observations, analytics_dashboard_definitions or analytics_alert_rules. The migration ledger did not list the Analytics baseline. This does not identify the failing migration. Reconcile history and replay 20260929150000_atlas_business_analytics_core.sql before the PR's 20261218190000 migration in the existing isolated Auth lab. Do not run the incremental migration alone or promote on this evidence.
