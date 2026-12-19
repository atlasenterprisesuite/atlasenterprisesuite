# Foundation D020 — controlled security closure

Base checkpoint: 1fd90e9fc914b52ac1b7c6d4b1026b3d7a262eeb.
D019 native runtime evidence: Actions run 50448840592, job 155662101480.
Do not inherit certification from that SHA.

- Central ACL candidate: eight explicitly scoped relations, only remove client/PUBLIC TRUNCATE; preserve all other ACLs and server-role TRUNCATE. Verify RLS and effective privileges and replay twice in the native disposable database. Not a production migration.
- D020 policy serialization: protect both policy relations until transaction end, after target lock acquisition and before final authorization. A bounded late barrier uses genuine Auth, invoker wrappers and an advisory lock after the actual RPC returns, before its transaction commits. Observe granted authority locks and require SQLSTATE 55P03 for three attempted authority changes. Wrapper objects exist only in isolated lab. Global SHARE locks allow concurrent readers but serialize policy writes; measure latency/deadlocks in staging before production. Do not claim that unrestricted database superusers are contained.
- Evidence: Ed25519 signature over fixed versioned fields and SHA-256 digest, independently configured collector public key. Unsigned records remain unverified and observe-only. A collector signature is not a Supabase-issued signature; production collector custody and key provisioning are external acceptance controls.
- Repair: separate Ed25519 authority, exact SHA/module, five-minute max lifetime, one allowed local operation (deduplicate identical diagnostic records), nonce replay rejection, conflict refusal, bounded local ledger and exclusive writer lock. Atomic write; no remote execution, no API spend. A stale lock requires operator reconciliation.
- Production gates: complete exact-SHA native suite and repository CI, verify production ACL/source equivalence and approved migration/rollback, configure authorized collector and repair authority separately, then stage, deploy and E2E. Never remove the explicit P0 gate just to make CI green.

## D020 follow-up

Native run 50450108310 reached the central ACL check but stopped at the
old domain candidate blob pin. Keep the integrity control, update its expected
blob, and add a static regression check for all three candidate files.
Future-table ACL candidate targets only the owner-controlled public-schema
default; other creator roles require their legitimate separate authority.
The native probe creates and removes a disposable empty relation, checks
effective client and service privileges, and runs the candidate twice.
