import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSunoAudioClient } from '../../supabase/functions/atlas-creator/_shared/suno_audio.mjs';
const id='6e2b0f3a-1c5d-4a2e-9f81-7c11f9e24b08';
const audio={id,status:'complete',title:'Synthetic',created_at:'2026-01-01T00:00:00Z',song_url:'https://suno.com/song/'+id};
const usage={plan_id:'synthetic',features:['audio.read'],metered_features:{},total_usage:{limits:{per_month:10},usage:{monthly:0}}};
const words={audio_id:id,status:'complete',words:[{word:'luz',start_s:0,end_s:1,success:true,p_align:0.9}]};
function fixture(response, permit=()=>true){
  const calls=[];
  const client=createSunoAudioClient({apiKey:'sk_live_synthetic_test',authorize:permit,fetchImpl:async (url,opts)=>{
    calls.push({url,opts});return new Response(JSON.stringify(response),{status:200});
  }});
  return {client,calls};
}
test('usage requests only the fixed endpoint using bearer and no redirects',async()=>{
  const {client,calls}=fixture(usage);
  assert.deepEqual(await client.getUsage(),usage);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'https://api.suno.com/v0/account/usage');
  assert.equal(calls[0].opts.headers.Authorization,'Bearer sk_live_synthetic_test');
  assert.equal(calls[0].opts.method,'GET');
  assert.equal(calls[0].opts.redirect,'error');
});
test('audio status only exposes validated fields and link',async()=>{
  const {client,calls}=fixture({...audio,metadata:{lyrics:'private'}});
  const result=await client.getAudio(id);
  assert.equal(result.status,'complete');assert.equal(result.song_url,audio.song_url);
  assert.equal(result.metadata,undefined);
  assert.equal(calls[0].url,'https://api.suno.com/v0/audio/'+id);
});
test('queued clips and unavailable alignment have terminal-safe state',async()=>{
  for (const status of ['submitted','queued','streaming','complete','error']){
    const {client}=fixture({...audio,status});assert.equal((await client.getAudio(id)).status,status);
  }
  const {client}=fixture({audio_id:id,status:'unavailable',words:[]});
  assert.equal((await client.getAlignment(id,{consent:true})).status,'unavailable');
});
test('alignment requires explicit consent and authorized clip before network',async()=>{
  const {client,calls}=fixture(words);
  await assert.rejects(client.getAlignment(id),/consent_required/);
  assert.equal(calls.length,0);
  const denied=fixture(words,()=>false);
  await assert.rejects(denied.client.getAlignment(id,{consent:true}),/not_authorized/);
  assert.equal(denied.calls.length,0);
});
test('alignment returns timed words for authorized clip',async()=>{
  const {client,calls}=fixture(words);
  assert.deepEqual(await client.getAlignment(id,{consent:true}),words);
  assert.equal(calls[0].url,'https://api.suno.com/v0/audio/'+id+'/lyrics-alignment');
});
test('authorization failures, unknown ID and keys fail before network',async()=>{
  const {client,calls}=fixture(audio,()=>false);
  await assert.rejects(client.getAudio(id),/not_authorized/);
  await assert.rejects(client.getUsage(),/not_authorized/);
  await assert.rejects(client.getAudio('../../account/usage'),/invalid_clip_id/);
  assert.equal(calls.length,0);
  assert.throws(()=>createSunoAudioClient({apiKey:'sk_live_<your-key>',authorize:()=>true}),/unconfigured/);
});
test('response IDs, states, invalid word spans and unsafe links fail closed',async()=>{
  await assert.rejects(fixture({...audio,id:'other'}).client.getAudio(id),/invalid_response/);
  await assert.rejects(fixture({...audio,status:'bogus'}).client.getAudio(id),/invalid_response/);
  await assert.rejects(fixture({...words,words:[{...words.words[0],end_s:-1}]}).client.getAlignment(id,{consent:true}),/invalid_response/);
  assert.equal((await fixture({...audio,song_url:'https://evil.invalid'}).client.getAudio(id)).song_url,null);
});
test('no generation, upload, streaming or raw provider error surfaces',async()=>{
  const client=createSunoAudioClient({apiKey:'sk_live_synthetic_test',authorize:()=>true,fetchImpl:async()=>new Response('sensitive', {status:403})});
  assert.deepEqual(Object.keys(client).sort(),['getAlignment','getAudio','getUsage']);
  await assert.rejects(client.getUsage(),e=>e.message==='suno_http_403');
});
