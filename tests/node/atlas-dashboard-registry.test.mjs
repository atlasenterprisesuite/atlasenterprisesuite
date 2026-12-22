import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDashboardRegistry } from '../../apps/web/src/modules/analytics/dashboardRegistry.ts';

const org = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const registryRow = { org_id: org, source_key: 'commerce', module: 'commerce', source_kind: 'internal', source_state: 'verified', verified_at: '2026-12-18T12:00:00Z', last_observed_at: '2026-12-18T12:00:00Z' };
function fixture(overrides = {}) {
 const calls = []; let session = 'fixture-session-a';
 const deps = {
  getSession: () => session,
  getScope: async () => ({ organizationId: org, active: true }),
  authorizedJson: async (path, init) => {
   calls.push({ path, init });
   if (path.endsWith('/rpc/has_identity_permission')) return true;
   if (path.startsWith('/rest/v1/analytics_source_registry?')) return [{...registryRow}];
   throw new Error('unexpected API request');
  }, ...overrides
 };
 return { deps, calls, changeSession: () => { session = 'fixture-session-b'; } };
}

test('reads only canonical source registry and permission RPC for active organization', async () => {
 const { deps, calls } = fixture(); const result = await loadDashboardRegistry(deps);
 assert.equal(result.organizationId, org); assert.equal(result.sources.length, 1);
 assert.equal(result.sources[0].state, 'verified');
 assert.equal(calls.length, 3);
 for (const c of [calls[0], calls[2]]) {
  assert.equal(c.path, '/rest/v1/rpc/has_identity_permission');
  assert.deepEqual(JSON.parse(c.init.body), { o: org, p: 'analytics.read' });
 }
 const url = new URL('https://fixture.invalid' + calls[1].path);
 assert.equal(url.searchParams.get('org_id'), 'eq.'+org);
 assert.equal(url.searchParams.get('limit'),'101');
 assert.equal(calls[1].init.method,'GET');
 assert.ok(!url.searchParams.get('select').includes('verification_evidence'));
});
test('denies missing identity before any request', async () => {
 const { deps,calls }=fixture({getSession:()=>''}); await assert.rejects(loadDashboardRegistry(deps),/identity_required/);assert.equal(calls.length,0);
});
test('denies inactive or malformed organization scope', async () => {
 for (const scope of [{organizationId:org,active:false},{organizationId:'invalid',active:true}]) {
  const {deps,calls}=fixture({getScope:async()=>scope});await assert.rejects(loadDashboardRegistry(deps),/active_organization_required/);assert.equal(calls.length,0);
 }
});
test('denies missing analytics.read permission and does not query data', async () => {
 const {deps}=fixture({authorizedJson:async(path)=>{assert.ok(path.endsWith('/rpc/has_identity_permission'));return false}});
 await assert.rejects(loadDashboardRegistry(deps),/analytics_permission_required/);
});
test('non-boolean authorization response is not accepted',async()=>{const {deps}=fixture({authorizedJson:async()=>({ok:true})});await assert.rejects(loadDashboardRegistry(deps),/analytics_permission_required/)});
test('API error does not substitute fake data', async()=>{const {deps}=fixture({authorizedJson:async()=>{throw new Error('network error')}});await assert.rejects(loadDashboardRegistry(deps),/network error/)});
function fakeRows(rows) { return fixture({authorizedJson:async(path)=>path.endsWith('/rpc/has_identity_permission')?true:rows}).deps }
test('authorized empty registry returns empty array',async()=>assert.deepEqual((await loadDashboardRegistry(fakeRows([]))).sources,[]));
test('cross-tenant response is rejected completely',async()=>await assert.rejects(loadDashboardRegistry(fakeRows([registryRow,{...registryRow,org_id:other}])),/invalid_registry_response/));
test('unknown state, invalid dates, demo-verified and duplicate keys are rejected',async()=>{
 for(const rows of [[{...registryRow,source_state:'connected'}],[{...registryRow,verified_at:'bad'}],[{...registryRow,source_kind:'demo'}],[registryRow,registryRow]])await assert.rejects(loadDashboardRegistry(fakeRows(rows)),/invalid_registry_response/);
});
test('non-array and truncated registry are not represented as complete',async()=>{
 for(const rows of [{},Array.from({length:101},(_,i)=>({...registryRow,source_key:'s'+i}))])await assert.rejects(loadDashboardRegistry(fakeRows(rows)),/invalid_registry_response|registry_limit_exceeded/);
});
test('revocation during registry read prevents rendering',async()=>{
 let p=0;const {deps}=fixture({authorizedJson:async(path)=>path.endsWith('/rpc/has_identity_permission')?++p===1:[registryRow]});await assert.rejects(loadDashboardRegistry(deps),/analytics_permission_required/);
});
test('session change during registry read invalidates data',async()=>{
 const f=fixture(); f.deps.authorizedJson=async(path)=>{if(path.endsWith('/rpc/has_identity_permission'))return true;f.changeSession();return [registryRow]};await assert.rejects(loadDashboardRegistry(f.deps),/session_changed/);
});
test('organization context change invalidates data',async()=>{
 let count=0;const {deps}=fixture({getScope:async()=>({organizationId:++count===1?org:other,active:true})});await assert.rejects(loadDashboardRegistry(deps),/organization_changed/);
});
test('cancelled load does not request data',async()=>{
 const {deps,calls}=fixture();const controller=new AbortController();controller.abort();await assert.rejects(loadDashboardRegistry(deps,controller.signal));assert.equal(calls.length,0);
});
