import test from 'node:test';
import assert from 'node:assert/strict';
import {loadMissionControl} from '../../apps/web/src/modules/analytics/missionControlProjection.ts';
const org='11111111-1111-1111-1111-111111111111', workflow='22222222-2222-2222-2222-222222222222';
const other='33333333-3333-3333-3333-333333333333';
function setup(change={}) {
  let token='synthetic', calls=[];
  const payload={ok:true,workflow:{id:workflow,org_id:org,tenant_id:org,status:'now'},tasks:[{id:'t',org_id:org,tenant_id:org,workflow_id:workflow,title:'Synthetic task',module:'Finance',status:'blocked'}],evidence:[{id:'e',task_id:'t',org_id:org,tenant_id:org,kind:'ci',verified:true,created_at:'2026-12-20T12:00:00Z'}]};
  const d={session:()=>token,scope:async()=>({organizationId:org,active:true}),authorizedJson:async(path,init)=>{
    calls.push([path,init.method,init.body]);
    if(path.includes('has_identity_permission'))return true;
    if(path.includes('atlas-execution'))return payload;
    if(path.includes('atlas-memory'))return {ok:true,organization_id:org,stats:{total_records:2,approved:1}};
    throw Error('unexpected_route');
  },...change};
  return {d,payload,calls,revoke:()=>token='changed'};
}
test('synthetic authorized source states and evidence',async()=>{const {d,calls}=setup();const s=await loadMissionControl(d,workflow);assert.equal(s.tasks[0].status,'blocked');assert.equal(s.evidence[0].recordedVerified,true);assert.deepEqual(s.memory,{total:2,approved:1});assert.equal(calls.length,6);assert.equal(JSON.parse(calls[2][2]).operation,'get_state');assert.equal(calls[3][1],'GET');});
test('anonymous no requests',async()=>{const {d,calls}=setup({session:()=>''});await assert.rejects(loadMissionControl(d,workflow),/identity/);assert.equal(calls.length,0);});
test('denied first permission no data',async()=>{const {d}=setup({authorizedJson:async()=>false});await assert.rejects(loadMissionControl(d,workflow),/permission/);});
test('invalid workflow no requests',async()=>{const {d,calls}=setup();await assert.rejects(loadMissionControl(d,'bad'),/workflow/);assert.equal(calls.length,0);});
test('tenant mismatch workflow denied',async()=>{const {d,payload}=setup();payload.workflow.org_id=other;await assert.rejects(loadMissionControl(d,workflow),/scope_mismatch/);});
test('tenant mismatch task denied',async()=>{const {d,payload}=setup();payload.tasks[0].org_id=other;await assert.rejects(loadMissionControl(d,workflow),/scope_mismatch/);});
test('evidence orphan denied',async()=>{const {d,payload}=setup();payload.evidence[0].task_id='orphan';await assert.rejects(loadMissionControl(d,workflow),/invalid_evidence/);});
test('invalid status denied',async()=>{const {d,payload}=setup();payload.tasks[0].status='invented';await assert.rejects(loadMissionControl(d,workflow),/unknown_status/);});
test('session changes during request',async()=>{const {d,revoke}=setup();const read=d.authorizedJson;d.authorizedJson=async(...args)=>{const value=await read(...args);if(args[0].includes('atlas-execution'))revoke();return value;};await assert.rejects(loadMissionControl(d,workflow),/session_changed/);});
test('organization changes before display',async()=>{const {d}=setup();let n=0;d.scope=async()=>({organizationId:++n===1?org:other,active:true});await assert.rejects(loadMissionControl(d,workflow),/scope_changed/);});
test('permission revoked before display',async()=>{const {d}=setup();let n=0;const read=d.authorizedJson;d.authorizedJson=async(...args)=>args[0].includes('has_identity_permission')?++n<=2:read(...args);await assert.rejects(loadMissionControl(d,workflow),/permission/);});
test('memory unavailable is never substituted',async()=>{const {d}=setup();const read=d.authorizedJson;d.authorizedJson=async(...args)=>{if(args[0].includes('atlas-memory'))throw Error('denied');return read(...args);};assert.equal((await loadMissionControl(d,workflow)).memory,null);});
test('aborted request returns no data',async()=>{const {d,calls}=setup();const controller=new AbortController();controller.abort();await assert.rejects(loadMissionControl(d,workflow,controller.signal));assert.equal(calls.length,0);});

for (const key of ['workflow','tasks','evidence']) {
  test('reject conflicting tenant on '+key, async()=>{
    const {d,payload}=setup();
    (key==='workflow'?payload.workflow:payload[key][0]).tenant_id=other;
    await assert.rejects(loadMissionControl(d,workflow),/tenant/);
  });
}
function withAgents() {
  const fixture=setup(), {d}=fixture, read=d.authorizedJson;
  const agent={id:other,org_id:org,tenant_id:org,name:'Lab',status:'online',last_seen_at:new Date().toISOString(),capabilities:['private']};
  let permissions=0,requests=0;
  d.authorizedJson=async(path,init)=>{
    const body=JSON.parse(init.body||'{}');
    if(body.p==='device.agent.read')return ++permissions<=fixture.limit;
    if(path==='/functions/v1/atlas-local-control'){
      requests++;
      assert.deepEqual(body,{operation:'agents.list',organization_id:org});
      return {ok:true,agents:[agent]};
    }
    return read(path,init);
  };
  return Object.assign(fixture,{agent,limit:2,requests:()=>requests});
}
test('agent read is opt in and projects only display fields',async()=>{
  const f=withAgents();
  await loadMissionControl(f.d,workflow);
  assert.equal(f.requests(),0);
  const s=await loadMissionControl(f.d,workflow,undefined,true);
  assert.deepEqual(s.agents,[{id:other,name:'Lab',lastSeenAt:f.agent.last_seen_at,online:true}]);
  assert.equal(f.requests(),1);
});
for(const limit of [0,1])test('agent permission denial or revocation '+limit,async()=>{
  const f=withAgents(); f.limit=limit;
  assert.equal((await loadMissionControl(f.d,workflow,undefined,true)).agents,null);
  assert.equal(f.requests(),limit);
});
test('foreign agent never displayed',async()=>{
  const f=withAgents(); f.agent.org_id=other;
  assert.equal((await loadMissionControl(f.d,workflow,undefined,true)).agents,null);
});
test('show only canonical full CI commit references without arbitrary URL data',async()=>{
  const {d,payload}=setup(),sha='a'.repeat(40);
  for(const suffix of [sha,sha+'?private',sha.slice(0,8)]){
    payload.evidence[0].reference='https://github.com/atlasenterprisesuite/atlasenterprisesuite/commit/'+suffix;
    const item=(await loadMissionControl(d,workflow)).evidence[0];
    assert.equal(item.commit,suffix===sha?sha:null);
    assert.equal(item.reference,undefined);
  }
});
test('verified flag cannot substitute for authenticated Evidence Bridge records',async()=>{
  const {d,payload}=setup();
  const [record]=payload.evidence;
  record.reference='https://github.com/atlasenterprisesuite/atlasenterprisesuite/commit/'+'a'.repeat(40);
  d.validateEvidence=()=>{throw Error('untrusted')};
  assert.equal((await loadMissionControl(d,workflow)).evidence[0].authenticated,false);
  d.validateEvidence=()=>true;
  assert.equal((await loadMissionControl(d,workflow)).evidence[0].authenticated,false);
});
