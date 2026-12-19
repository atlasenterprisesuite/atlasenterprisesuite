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
