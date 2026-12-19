import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('../../apps/atlas-orchestrator/atlas-ts-loader.mjs', import.meta.url);
const { connectedLogsEvidence } = await import('../../packages/execution/src/evidence-bridge.ts');
const { evaluateEvidenceBundle } = await import('../../packages/core/src/evidence.ts');
const sha = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const now = Date.parse('2026-12-19T01:00:00Z');
const input = {
  sha, expectedSha: sha,
  projectRef: 'abcdefghijklmnopqrst', expectedProjectRef: 'abcdefghijklmnopqrst',
  windowStart: '2026-12-19T00:00:00Z', windowEnd: '2026-12-19T00:59:00Z',
  requestGroups: 100, multiServiceGroups: 25,
  provenance: { kind: 'supabase-connected-logs', verified: true, authenticated: true,
    authoritative: true, source: 'supabase:query-logs', reference: 'sha256:' + digest,
    observedAt: '2026-12-19T01:00:00Z' },
  nowMs: now
};
test('authenticated correlation is diagnostic only, never production certification', () => {
  const result = connectedLogsEvidence(input);
  assert.equal(result.repairAction, 'diagnose-only');
  assert.equal(result.additionalCostAllowed, false);
  assert.equal(evaluateEvidenceBundle(result.bundle).productionReady, false);
  assert.equal(result.bundle.checks[0].status, 'pass');
});
test('empty or single-service results do not prove correlation', () => {
  const result = connectedLogsEvidence({...input, multiServiceGroups: 0});
  assert.equal(result.bundle.checks[0].status, 'unverified');
  assert.equal(result.repairAction, 'observe-only');
});
test('rejects cross-project, stale, malformed and unauthenticated evidence', () => {
  for (const replacement of [
    {expectedSha:'c'.repeat(40)}, {expectedProjectRef:'zzzzzzzzzzzzzzzzzzzz'},
    {multiServiceGroups:101}, {requestGroups: -1}, {requestGroups:1.5},
    {windowStart:'2026-12-17T00:00:00Z'}, {windowEnd:'2026-12-19T02:00:00Z'},
    {nowMs:now+86400000}, {provenance:{...input.provenance, authenticated:false}},
    {provenance:{...input.provenance, reference:'raw log entry'}},
    {provenance:{...input.provenance, source:'untrusted'}}
  ]) assert.throws(() => connectedLogsEvidence({...input, ...replacement}));
});
test('outputs contain aggregate counts, not raw log data or credentials', () => {
  const result = connectedLogsEvidence({...input, rawLogs:'PRIVATE_BODY'});
  assert.equal(JSON.stringify(result).includes('PRIVATE_BODY'), false);
});

test('Persistent Runner records one bounded diagnostic per evidence reference and SHA', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'atlas-logs-test-'));
  const runner = fileURLToPath(new URL('../../scripts/atlas-777-runner.mjs', import.meta.url));
  try {
    const file = join(dir, 'aggregate.json');
    const clock = Date.now();
    writeFileSync(file, JSON.stringify({...input, nowMs: clock,
      windowStart: new Date(clock-60000).toISOString(), windowEnd: new Date(clock-1000).toISOString(),
      provenance:{...input.provenance,observedAt:new Date(clock).toISOString()},rawLogs:'PRIVATE_BODY'}));
    const env = {...process.env, ATLAS_MODULE:'foundation', GITHUB_SHA:sha,
      ATLAS_CONNECTED_LOGS_FILE:file, ATLAS_CONNECTED_LOGS_PROJECT_REF:input.projectRef, ATLAS_PHASE:'0'};
    for(let i=0;i<2;i++) assert.equal(spawnSync(process.execPath,[runner],{cwd:dir,env}).status,0);
    const ledger = JSON.parse(readFileSync(join(dir,'artifacts/atlas-777/ledger.json'),'utf8'));
    assert.equal(ledger.connected_logs_diagnostics.length,1);
    assert.equal(ledger.verified_count,0);
    assert.equal(ledger.status,'blocked');
    assert.equal(JSON.stringify(ledger).includes('PRIVATE_BODY'),false);
    assert.equal(spawnSync(process.execPath,[runner],{cwd:dir,env:{...env,ATLAS_CONNECTED_LOGS_PROJECT_REF:'z'.repeat(20)}}).status,1);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('signed attestation binds scope, counts and time; altered and forged evidence is rejected', async () => {
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { canonicalConnectedLogs, verifyConnectedLogsAttestation } = await import('../../scripts/atlas-777-attestation.mjs');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const { publicKey: wrongKey } = generateKeyPairSync('ed25519');
  const signed = {...input, provenance:{...input.provenance}};
  const { bytes, reference } = canonicalConnectedLogs(signed);
  signed.provenance.reference = reference;
  signed.signature = sign(null,bytes,privateKey).toString('base64');
  assert.equal(verifyConnectedLogsAttestation(signed, publicKey).reference,reference);
  assert.throws(()=>verifyConnectedLogsAttestation({...signed, requestGroups:101},publicKey));
  assert.throws(()=>verifyConnectedLogsAttestation(signed,wrongKey));
  assert.throws(()=>verifyConnectedLogsAttestation({...signed,signature:undefined},publicKey));
  assert.throws(()=>verifyConnectedLogsAttestation({...signed,projectRef:'z'.repeat(20)},publicKey));
});

test('authorized repair is scoped, single purpose and short lived', async () => {
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { canonicalRepairAuthorization, verifyRepairAuthorization, repairDiagnosticLedger } = await import('../../scripts/atlas-777-attestation.mjs');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const request = {version:1,action:'deduplicate-diagnostic-ledger',module:'foundation',
    sha,nonce:'a'.repeat(32),issuedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+60000).toISOString()};
  request.signature = sign(null,canonicalRepairAuthorization(request),privateKey).toString('base64');
  const checked = verifyRepairAuthorization(request,publicKey,{sha,module:'foundation',nowMs:now});
  assert.throws(()=>verifyRepairAuthorization({...request,action:'deploy'},publicKey,{sha,module:'foundation',nowMs:now}));
  assert.throws(()=>verifyRepairAuthorization(request,publicKey,{sha,module:'foundation',nowMs:now+61000}));
  assert.throws(()=>verifyRepairAuthorization(request,publicKey,{sha:'c'.repeat(40),module:'foundation',nowMs:now}));
  const row = {reference:'sha256:'+digest,sha,status:'unverified',action:'observe-only'};
  const ledger = {sha,module:'foundation',connected_logs_diagnostics:[row,{...row}],status:'blocked'};
  assert.equal(repairDiagnosticLedger(ledger,checked).removed,1);
  assert.equal(ledger.connected_logs_diagnostics.length,1);
  assert.equal(ledger.status,'blocked');
  assert.throws(()=>repairDiagnosticLedger(ledger,checked));
});

test('Runner executes only signed local repair, rejects replay, preserves P0', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { spawnSync } = await import('node:child_process');
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { canonicalConnectedLogs, canonicalRepairAuthorization } = await import('../../scripts/atlas-777-attestation.mjs');
  const dir = mkdtempSync(join(tmpdir(),'atlas-repair-test-'));
  const runner = fileURLToPath(new URL('../../scripts/atlas-777-runner.mjs',import.meta.url));
  try {
    const collector=generateKeyPairSync('ed25519'), authority=generateKeyPairSync('ed25519');
    const collectorPath=join(dir,'collector.pub'),authorityPath=join(dir,'authority.pub');
    writeFileSync(collectorPath,collector.publicKey.export({type:'spki',format:'pem'}));
    writeFileSync(authorityPath,authority.publicKey.export({type:'spki',format:'pem'}));
    const clock=Date.now(), logsPath=join(dir,'aggregate.json'), repairPath=join(dir,'repair.json');
    const logs={...input,windowStart:new Date(clock-60000).toISOString(),windowEnd:new Date(clock-1000).toISOString(),
       provenance:{...input.provenance,observedAt:new Date(clock).toISOString()}};
    const {bytes,reference}=canonicalConnectedLogs(logs);
    logs.provenance.reference=reference; logs.signature=sign(null,bytes,collector.privateKey).toString('base64');
    writeFileSync(logsPath,JSON.stringify(logs));
    const env={...process.env,ATLAS_MODULE:'foundation',GITHUB_SHA:sha,ATLAS_PHASE:'0',
      ATLAS_CONNECTED_LOGS_FILE:logsPath,ATLAS_CONNECTED_LOGS_TRUST_KEY:collectorPath,
      ATLAS_CONNECTED_LOGS_PROJECT_REF:input.projectRef};
    const invoke=e=>spawnSync(process.execPath,[runner],{cwd:dir,env:e});
    assert.equal(invoke(env).status,0);
    const ledgerPath=join(dir,'artifacts/atlas-777/ledger.json');
    const ledger=JSON.parse(readFileSync(ledgerPath,'utf8'));
    assert.equal(ledger.connected_logs_diagnostics[0].provenance,'configured-collector-signature-verified');
    ledger.connected_logs_diagnostics.push({...ledger.connected_logs_diagnostics[0]});
    writeFileSync(ledgerPath,JSON.stringify(ledger));
    const repair={version:1,action:'deduplicate-diagnostic-ledger',module:'foundation',sha,nonce:'c'.repeat(32),
      issuedAt:new Date(clock-1000).toISOString(),expiresAt:new Date(clock+120000).toISOString()};
    repair.signature=sign(null,canonicalRepairAuthorization(repair),authority.privateKey).toString('base64');
    writeFileSync(repairPath,JSON.stringify(repair));
    const repairEnv={...env,ATLAS_AUTHORIZED_REPAIR_FILE:repairPath,ATLAS_REPAIR_AUTHORITY_KEY:authorityPath};
    assert.equal(invoke({...repairEnv,ATLAS_REPAIR_AUTHORITY_KEY:collectorPath}).status,1);
    assert.equal(invoke(repairEnv).status,0);
    const result=JSON.parse(readFileSync(ledgerPath,'utf8'));
    assert.equal(result.connected_logs_diagnostics.length,1);
    assert.equal(result.authorized_repairs[0].removed,1);
    assert.equal(result.status,'blocked');
    assert.equal(result.verified_count,0);
    assert.equal(invoke(repairEnv).status,1);
    assert.deepEqual(JSON.parse(readFileSync(ledgerPath,'utf8')),result);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
