import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCreatorSuno } from '../../supabase/functions/atlas-creator/_shared/suno_connector.mjs';
const owner='10000000-0000-4000-8000-000000000001', org='10000000-0000-4000-8000-000000000002';
const clip='synthetic-clip', user={userId:owner,orgId:org,permissions:['creator.read','creator.manage_providers','creator.generate']};
const config={apiKey:'sk_live_synthetic_test',ownerUserId:owner,organizationId:org,clipIds:clip};
function fixture(overrides={}){
  const calls=[], audits=[];
  const exec=(action,options={})=>runCreatorSuno({action,ctx:user,config,
    audit:async event=>{audits.push(event);},fetchImpl:async(url,opts)=>{
      calls.push({url,opts});assert.equal(audits.length,calls.length);
      if(url.endsWith('/usage'))return Response.json({plan_id:'test',features:[],metered_features:{}});
      if(url.endsWith('/lyrics-alignment'))return Response.json({audio_id:clip,status:'processing',words:[]});
      return Response.json({id:clip,status:'complete',title:'Synthetic',created_at:'2026-12-01'});
    },...overrides,...options});
  return {exec,calls,audits};
}
test('unconfigured or malformed binding is fail closed and non-network',async()=>{
  for(const cfg of [{},{...config,ownerUserId:''},{...config,clipIds:'../invalid'}]){
    const f=fixture({config:cfg});const status=await f.exec('status');
    assert.equal(status.configured,false);await assert.rejects(f.exec('usage'),/suno_unconfigured/);assert.equal(f.calls.length,0);
  }
});
test('owner AND org identity, real permission and allowlisted ID required',async()=>{
  for(const ctx of [{...user,userId:org},{...user,orgId:owner},{...user,permissions:[]}]){
    const f=fixture({ctx});await assert.rejects(f.exec('audio',{clipId:clip}),/suno_not_authorized/);assert.equal(f.calls.length,0);
  }
  const f=fixture();await assert.rejects(f.exec('audio',{clipId:'unbound'}),/suno_not_authorized/);assert.equal(f.calls.length,0);
});
test('owner status lists only bound clips and never returns credentials',async()=>{
  const f=fixture();const status=await f.exec('status');
  assert.deepEqual(status,{configured:true,clip_ids:[clip],generation_available:false});
  assert.equal(f.calls.length,0);
});
test('account usage requires manage permission; alignment requires generate and consent',async()=>{
  const f=fixture({ctx:{...user,permissions:['creator.read']}});
  await assert.rejects(f.exec('usage'),/suno_not_authorized/);
  await assert.rejects(f.exec('alignment',{clipId:clip,consent:true}),/suno_not_authorized/);
  const g=fixture();await assert.rejects(g.exec('alignment',{clipId:clip}),/suno_consent_required/);assert.equal(g.calls.length,0);
});
test('audit must complete before a remote call',async()=>{
  const f=fixture({audit:async()=>{throw new Error('private audit failure');}});
  await assert.rejects(f.exec('audio',{clipId:clip}),/suno_audit_unavailable/);assert.equal(f.calls.length,0);
});
test('metadata, usage and consented alignment use exactly one audited request each',async()=>{
  const f=fixture();
  assert.equal((await f.exec('audio',{clipId:clip})).status,'complete');
  assert.equal((await f.exec('usage')).plan_id,'test');
  assert.equal((await f.exec('alignment',{clipId:clip,consent:true})).status,'processing');
  assert.equal(f.calls.length,3);assert.equal(f.audits.length,3);
  assert.equal(JSON.stringify(f.audits).includes('sk_live'),false);
});
test('unimplemented actions and missing audit fail closed',async()=>{
  const f=fixture();await assert.rejects(f.exec('generate'),/suno_not_authorized/);
  await assert.rejects(f.exec('usage',{audit:undefined}),/suno_audit_unavailable/);assert.equal(f.calls.length,0);
});
