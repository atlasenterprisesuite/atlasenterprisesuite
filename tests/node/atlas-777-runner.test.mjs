import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const runner = await import('../../scripts/atlas-777-runner.mjs');
const identity = { module: 'geo', sha: 'a'.repeat(40), repository: 'atlasenterprisesuite/atlasenterprisesuite', ref: 'refs/heads/main', run_id: '100', run_number: 10, run_attempt: 1 };
const current = { ...identity, run_id: '101', run_number: 11 };
const prior = { id: 100, run_number: 10, run_attempt: 1, display_title: 'ATLAS 777 [geo]', head_sha: identity.sha, head_branch: 'main', head_repository: { full_name: identity.repository }, repository: { full_name: identity.repository }, status: 'completed', event: 'workflow_dispatch' };
function tmp(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-runner-')); t.after(() => fs.rmSync(dir, {recursive:true,force:true})); return dir; }
function fresh() { return runner.createLedger(identity); }
test('T001 creates a blocked ordered queue and cannot certify production', () => {
  const l = fresh();
  assert.equal(l.status, 'blocked');
  assert.deepEqual(l.queue.map(x => x.id), ['node','unit','integration','typecheck','build']);
  assert.equal(l.phases.length,14);
  assert.equal(l.verified_count,0);
});
test('T002 rejects tampered, foreign, and forged checkpoints', () => {
  const l = fresh();
  for (const mutate of [
    x => x.sha = 'b'.repeat(40),
    x => x.module = 'other',
    x => x.ref = 'refs/heads/other',
    x => x.queue[0].status = 'verified',
    x => x.phases[13].status = 'verified',
    x => x.queue.push(x.queue[0]),
    x => x.queue[0].attempts = 3,
  ]) {
    const bad = structuredClone(l); mutate(bad);
    assert.throws(() => runner.validateLedger(bad,identity));
  }
});
test('T003 persists verified work and resumes only the next task', () => {
  const l = fresh();
  runner.beginTask(l,identity,'node'); runner.completeTask(l,identity,'node',0);
  runner.beginTask(l,identity,'unit'); runner.completeTask(l,identity,'unit',0);
  const restored = runner.resumeLedger(l,current,prior);
  assert.equal(runner.nextTask(restored),'integration');
  assert.equal(restored.queue[1].evidence.run_id,'100');
  assert.equal(restored.phases[6].status,'verified');
  assert.equal(restored.phases[10].status,'unverified');
  assert.equal(restored.run_id,'101');
});
test('T004 interruption and failures consume bounded attempts; later tasks never leapfrog', () => {
  const l = fresh();
  assert.throws(() => runner.beginTask(l,identity,'unit'));
  runner.beginTask(l,identity,'node');
  const resumed = runner.resumeLedger(l,current,prior);
  assert.equal(runner.nextTask(resumed),'node');
  runner.beginTask(resumed,current,'node'); runner.completeTask(resumed,current,'node',1);
  assert.equal(resumed.queue[0].status,'exhausted');
  assert.throws(() => runner.nextTask(resumed));
});
test('T005 atomic checkpoint round trip preserves prior valid file', t => {
  const dir=tmp(t), file=path.join(dir,'ledger.json');
  const l=fresh(); runner.writeLedger(file,l);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),l);
  const bad=structuredClone(l); bad.status='verified';
  assert.throws(() => runner.writeLedger(file,bad));
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),l);
  assert.deepEqual(fs.readdirSync(dir),['ledger.json']);
});
test('T006 restore exact prior run with verified archive digest', async t => {
  const dir=tmp(t); fs.writeFileSync(path.join(dir,'ledger.json'),JSON.stringify(fresh()));
  assert.equal(spawnSync('zip',['-q','checkpoint.zip','ledger.json'],{cwd:dir}).status,0);
  const zip=fs.readFileSync(path.join(dir,'checkpoint.zip'));
  const artifact={id:123,name:'atlas-777-evidence-geo-100-1',expired:false,size_in_bytes:zip.length,digest:'sha256:'+createHash('sha256').update(zip).digest('hex')};
  const fetchMock=async url => {
    if (String(url).includes('/workflows/')) return Response.json({total_count:1,workflow_runs:[prior]});
    if (String(url).endsWith('/runs/100/artifacts?per_page=100')) return Response.json({total_count:1,artifacts:[artifact]});
    if (String(url).endsWith('/artifacts/123/zip')) return new Response(zip);
    throw Error('unexpected URL '+url);
  };
  const restored=await runner.restoreLedger(current,'token',fetchMock);
  assert.equal(restored.run_id,'101');
  assert.equal(restored.restored_from.run_id,'100');
  artifact.digest='sha256:'+'0'.repeat(64);
  await assert.rejects(runner.restoreLedger(current,'token',fetchMock),/digest/i);
});
test('T007 missing artifact, current run retry, and API failure fail closed', async () => {
  const fetchMock=async url => String(url).includes('/workflows/') ? Response.json({total_count:1,workflow_runs:[prior]}) : Response.json({total_count:0,artifacts:[]});
  await assert.rejects(runner.restoreLedger(current,'token',fetchMock),/artifact/i);
  await assert.rejects(runner.restoreLedger({...current,run_attempt:2},'token',fetchMock),/attempt/i);
  await assert.rejects(runner.restoreLedger(current,'token',async()=>new Response('',{status:403})),/403/);
});
test('T008 no previous run is the only fresh-start path; foreign runs are rejected', async () => {
  const l=await runner.restoreLedger(current,'token',async()=>Response.json({total_count:0,workflow_runs:[]}));
  assert.equal(l.run_id,'101'); assert.equal(runner.nextTask(l),'node');
  await assert.rejects(runner.restoreLedger(current,'token',async()=>Response.json({total_count:1,workflow_runs:[{...prior,head_sha:'b'.repeat(40)}]})),/identity/i);
});
test('T009 real CLI persists queue and never reexecutes completed validation tasks', t => {
  const dir=tmp(t);
  const bin=path.join(dir,'bin');fs.mkdirSync(bin);
  const log=path.join(dir,'commands.log');
  fs.writeFileSync(path.join(bin,'npm'),'#!/bin/sh\nprintf "%s\\n" "$*" >> "$ATLAS_TEST_LOG"\n',{mode:0o700});
  const ledgerFile=path.join(dir,'artifacts','atlas-777','ledger.json');
  runner.writeLedger(ledgerFile,fresh());
  const env={...process.env,PATH:bin+path.delimiter+process.env.PATH,ATLAS_TEST_LOG:log,ATLAS_MODULE:identity.module,GITHUB_SHA:identity.sha,GITHUB_REPOSITORY:identity.repository,GITHUB_REF:identity.ref,GITHUB_RUN_ID:identity.run_id,GITHUB_RUN_NUMBER:String(identity.run_number),GITHUB_RUN_ATTEMPT:'1',ATLAS_EXECUTION_AUTHORIZED:'true'};
  delete env.GH_TOKEN; delete env.GITHUB_TOKEN;
  const cli=new URL('../../scripts/atlas-777-runner.mjs',import.meta.url);
  const invoke=()=>spawnSync(process.execPath,[cli.pathname,'execute'],{cwd:dir,env,encoding:'utf8'});
  assert.equal(invoke().status,0);
  const commands=fs.readFileSync(log,'utf8');
  assert.equal(commands,'ci\nrun test:node\nrun test:unit\nrun test:integration\nrun typecheck\nrun build\n');
  assert.equal(invoke().status,0);
  assert.equal(fs.readFileSync(log,'utf8'),commands);
  const l=JSON.parse(fs.readFileSync(ledgerFile));
  assert.equal(l.queue.filter(t=>t.status==='verified').length,5);
  assert.equal(l.status,'blocked');
  env.ATLAS_EXECUTION_AUTHORIZED='false';
  assert.notEqual(invoke().status,0);
});
test('T010 fail closed on truncated or unstable API results', async () => {
  await assert.rejects(runner.restoreLedger(current,'token',async()=>Response.json({total_count:101,workflow_runs:[]})),/Incomplete/);
  await assert.rejects(runner.restoreLedger(current,'token',async()=>Response.json({total_count:1001,workflow_runs:[]})),/Incomplete/);
});
