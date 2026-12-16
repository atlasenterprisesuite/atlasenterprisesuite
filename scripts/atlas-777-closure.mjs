import { createPublicKey, verify } from 'node:crypto';
export const ATLAS_PHASES = Object.freeze(["Inventory and diagnosis","Scope and contracts","Reconcile with main","Adapters and services","OAuth and secrets","Audit and RBAC","Unit tests","Integration tests","E2E and security","Pull request","CI","Staging and rollback","Release and deployment","Production verification"]);
/** ATLAS 777 closure gate: evaluates existing canonical evidence; never manufactures it. */
export function evaluateClosure({ledger, evidence, approval, production} = {}) {
  const blockers = [];
  const failed = [];
  if (!ledger || !Array.isArray(ledger.phases) || ledger.phases.length !== 14) blockers.push('ledger:missing-or-invalid');
  if (!ledger?.sha || !/^[a-f0-9]{40}$/.test(ledger.sha)) blockers.push('ledger:exact-sha-missing');
  if (Array.isArray(ledger?.phases)) {
    const seen = new Set();
    for (const [index, phase] of ledger.phases.entries()) {
      if (!phase || typeof phase.name !== 'string' || !phase.name.trim()) { blockers.push(`phase:${index + 1}:invalid-identity`); continue; }
      if (phase.name !== ATLAS_PHASES[index] || phase.number !== index + 1) blockers.push(`phase:${index + 1}:noncanonical`);
      const identity = phase.name.trim().toLowerCase();
      if (seen.has(identity)) blockers.push(`phase:${index + 1}:duplicate-identity`);
      seen.add(identity);
      if (phase.status === 'failed') failed.push(`phase:${index + 1}:${phase.name}`);
      else if (phase.status !== 'verified' || !Array.isArray(phase.evidence) || !phase.evidence.length) blockers.push(`phase:${index + 1}:unverified`);
    }
  }
  if (evidence?.outcome === 'FAIL') failed.push('canonical-evidence:fail');
  else if (evidence?.outcome !== 'PASS') blockers.push('canonical-evidence:not-pass');
  if (evidence?.sha !== ledger?.sha) blockers.push('canonical-evidence:sha-mismatch');
  if (approval?.status !== 'approved' || approval?.sha !== ledger?.sha) blockers.push('approval:missing-or-stale');
  if (production?.verified !== true) blockers.push('production:not-verified');
  if (production?.sha !== ledger?.sha) blockers.push('production:sha-mismatch');
  if (production?.environment !== 'production') blockers.push('production:wrong-environment');
  const outcome = failed.length ? 'FAIL' : blockers.length ? 'BLOCKED' : 'PASS';
  return {outcome, close_allowed:outcome === 'PASS', sha:ledger?.sha ?? null, failed, blockers};
}

/** Verify an exact signed envelope against a trust policy supplied by the protected runtime, never by the envelope. */
export function verifyClosureEnvelope({payload, signature}, {publicKey, issuer, sha, module, now = Date.now()} = {}) {
  try {
    if (typeof payload !== 'string' || typeof signature !== 'string' || !publicKey || !issuer || !module || !/^[a-f0-9]{40}$/.test(sha) || !Number.isFinite(now)) return null;
    const key = createPublicKey(publicKey);
    if (key.asymmetricKeyType !== 'ed25519' || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return null;
    if (!verify(null, Buffer.from(payload, 'utf8'), key, Buffer.from(signature, 'base64'))) return null;
    const value = JSON.parse(payload);
    if (value.version !== 1 || value.purpose !== 'atlas-777-closure' || value.issuer !== issuer || value.sha !== sha || value.module !== module) return null;
    if (!Number.isSafeInteger(value.issuedAt) || !Number.isSafeInteger(value.expiresAt) || value.issuedAt > now || value.expiresAt <= now || value.expiresAt - value.issuedAt > 300000) return null;
    return value;
  } catch { return null; }
}
