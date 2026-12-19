import fs from 'node:fs';
import path from 'node:path';
import { verifyConnectedLogsAttestation, verifyRepairAuthorization, repairDiagnosticLedger } from './atlas-777-attestation.mjs';

const moduleId = process.env.ATLAS_MODULE || 'global';
if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(moduleId)) {
  console.error('P0: Invalid module identifier');
  process.exit(1);
}
const phases = ['Inventory and diagnosis','Scope and contracts','Reconcile with main','Adapters and services','OAuth and secrets','Audit and RBAC','Unit tests','Integration tests','E2E and security','Pull request','CI','Staging and rollback','Release and deployment','Production verification'];
const dir = path.join('artifacts','atlas-777');
const file = path.join(dir,'ledger.json');
fs.mkdirSync(dir,{recursive:true});
// Serialize local ledger writers. A crash leaves a fail-closed stale lock for
// operator reconciliation rather than silently overwriting concurrent evidence.
const lockFile=file+'.lock';
const lockFd=fs.openSync(lockFile,'wx',0o600);
try {
const now = new Date().toISOString();
const existing = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : null;
const evidence = existing || {
  schema_version: 2,
  module: moduleId,
  run_id: process.env.GITHUB_RUN_ID || null,
  sha: process.env.GITHUB_SHA || null,
  generated_at: now,
  status: 'blocked',
  phases: phases.map((name,index)=>({number:index+1,name,status:'unverified',evidence:[]})),
  blockers: ['Production requires verified exact-SHA evidence and authorization']
};
if (evidence.module !== moduleId || evidence.sha !== (process.env.GITHUB_SHA || null)) {
  throw new Error('P0: Ledger identity mismatch');
}
// Optional, explicitly provisioned aggregate input. This never contacts
// Supabase/OpenAI, spends credits, writes production, or verifies a phase.
if (process.env.ATLAS_CONNECTED_LOGS_FILE) {
  const inputFile = process.env.ATLAS_CONNECTED_LOGS_FILE;
  if (fs.statSync(inputFile).size > 16384) throw new Error('P0: Diagnostic input too large');
  const raw = JSON.parse(fs.readFileSync(inputFile, 'utf8'));
  const { register } = await import('node:module');
  register('../apps/atlas-orchestrator/atlas-ts-loader.mjs', import.meta.url);
  const { connectedLogsEvidence } = await import('../packages/execution/src/evidence-bridge.ts');
  const keyFile=process.env.ATLAS_CONNECTED_LOGS_TRUST_KEY;
  const attested=Boolean(keyFile);
  if (attested) verifyConnectedLogsAttestation(raw,fs.readFileSync(keyFile));
  else if (raw.signature) throw new Error('P0: evidence trust anchor missing');
  const result = connectedLogsEvidence({
    ...raw,
    expectedSha: process.env.GITHUB_SHA,
    expectedProjectRef: process.env.ATLAS_CONNECTED_LOGS_PROJECT_REF,
    nowMs: Date.now()
  });
  const correlation = result.bundle.checks[0];
  const diagnostics = evidence.connected_logs_diagnostics ?? [];
  if (!Array.isArray(diagnostics)) throw new Error('P0: Invalid diagnostic ledger');
  if (!diagnostics.some(item => item.reference === correlation.reference)) {
    if (diagnostics.length >= 32) throw new Error('P0: Diagnostic ledger capacity reached');
    diagnostics.push({
      reference: correlation.reference,
      sha: evidence.sha,
      observed_at: correlation.observedAt,
      summary: correlation.detail,
      status: attested ? correlation.status : 'unverified',
      action: attested ? result.repairAction : 'observe-only',
      provenance: attested ? 'configured-collector-signature-verified' : 'asserted-by-input-not-independently-attested',
      additional_cost_allowed: false
    });
  }
  evidence.connected_logs_diagnostics = diagnostics;
}
if (process.env.ATLAS_AUTHORIZED_REPAIR_FILE) {
  const repairFile=process.env.ATLAS_AUTHORIZED_REPAIR_FILE;
  const trustKey=process.env.ATLAS_REPAIR_AUTHORITY_KEY;
  if (!trustKey || fs.statSync(repairFile).size>8192) throw new Error('P0: repair trust configuration missing');
  const authorization=verifyRepairAuthorization(JSON.parse(fs.readFileSync(repairFile,'utf8')),
    fs.readFileSync(trustKey),{sha:evidence.sha,module:moduleId,nowMs:Date.now()});
  repairDiagnosticLedger(evidence,authorization);
}
const phase = Number(process.env.ATLAS_PHASE || 0);
if (phase) {
  const allowed = {7:'unit',8:'integration',11:'ci'};
  if (!Object.hasOwn(allowed,phase) || process.env.ATLAS_STEP_RESULT !== 'success') {
    throw new Error('P0: Invalid or unverified phase result');
  }
  const item = evidence.phases[phase-1];
  item.status = 'verified';
  item.verified_at = now;
  item.evidence = [{kind:'github-actions-step',run_id:evidence.run_id,sha:evidence.sha,step:allowed[phase]}];
}
evidence.updated_at = now;
evidence.verified_count = evidence.phases.filter(p=>p.status==='verified').length;
evidence.progress_percent = Math.floor(evidence.verified_count / phases.length * 100);
evidence.status = 'blocked';
const tmp=file+'.'+process.pid+'.tmp';
try {
  fs.writeFileSync(tmp,JSON.stringify(evidence,null,2)+'\n',{flag:'wx',mode:0o600});
  fs.renameSync(tmp,file);
} finally { fs.rmSync(tmp,{force:true}); }
console.log(`ATLAS 777: ${evidence.verified_count}/14 evidence-backed phase checkpoints; production fail-closed.`);

} finally { fs.closeSync(lockFd); fs.unlinkSync(lockFile); }
