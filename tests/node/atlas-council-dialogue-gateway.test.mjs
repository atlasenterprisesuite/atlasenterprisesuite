import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
// Node's ESM loader does not resolve the existing core extensionless TS imports.
const hooks=registerHooks({resolve(spec,ctx,next){try{return next(spec,ctx)}catch(e){if(e.code==='ERR_MODULE_NOT_FOUND'&&spec.startsWith('.')&&!spec.endsWith('.ts'))return next(spec+'.ts',ctx);throw e}}});
const {createIntelligenceGateway,createIntelligenceRouter}=await import('../../supabase/functions/atlas-copilot/intelligence-gateway.mjs');
hooks.deregister();
const {createCouncilOrchestrator}=await import('../../supabase/functions/atlas-copilot/council-orchestrator.mjs');
const context={organization_id:'org',user_id:'user',session_id:'session',request_id:'req',permissions:['intelligence.use'],roles:['member']};
function setup({enabled=true,zero=true,verified=true,authorizeContext=async()=>context}={}){
  const calls=[], writes=[];
  const registry=new Map(['openai','gemini'].map(id=>[id,{execute:async()=>{calls.push(id);return {provider:id,model:'mock',text:'response '+calls.length,tool_calls:[]}}}]));
  const router=createIntelligenceRouter({providers:['openai','gemini'].map(id=>({id,configured:true,verified:id==='openai'||verified,capabilities:['generation'],profiles:['balanced']}))});
  const store={createConversation:async()=>({id:'thread'}),getConversation:async()=>({id:'thread'}),appendMessage:async x=>{writes.push(x)},listMessages:async()=>[{role:'user',content:{text:'hello'}}],startRequest:async()=>({id:'request'}),completeRequest:async x=>writes.push(x),failRequest:async x=>writes.push(x)};
  const gateway=createIntelligenceGateway({router,registry,council:createCouncilOrchestrator({registry}),store,authorizeContext,costPolicy:{dialogue_enabled:enabled,enforce_zero_cost:true,zero_cost_providers:zero?['openai','gemini']:['gemini']}});
  const execute=(patch={},signal)=>gateway.execute({context,request:{message:'hello',mode:'council',dialogue_turns:4,...patch},signal});
  return {execute,calls,writes};
}
test('gateway persists speaker and listener with canonical conversation and trace',async()=>{
  const {execute,calls,writes}=setup();const r=await execute();
  assert.deepEqual(calls,['openai','gemini','openai','gemini']);
  assert.deepEqual(r.providers,['openai','gemini']);assert.equal(r.automatic_api_cost_usd,0);
  const message=writes.find(w=>w.role==='assistant');assert.equal(message.conversation_id,'thread');assert.equal(message.context.organization_id,'org');
  assert.equal(message.content.routing.turn_count,4);assert.equal(message.content.contributions[2].listener,'gemini');
});
for(const [name,options,code] of [
 ['default-off',{enabled:false},'dialogue_disabled'],
 ['zero-cost gate',{zero:false},'dialogue_zero_cost_required'],
 ['unverified Gemini',{verified:false},'provider_unavailable']
])test(name,async()=>{const {execute,calls,writes}=setup(options);await assert.rejects(execute(),{code});assert.equal(calls.length,0);assert.equal(writes.length,0)});
test('gateway rejects mismatched mode',async()=>{const {execute,calls}=setup();await assert.rejects(execute({mode:'openai'}),{code:'invalid_dialogue_turns'});assert.equal(calls.length,0)});
test('gateway denies cross-tenant revocation before second provider',async()=>{
 let n=0;const {execute,calls,writes}=setup({authorizeContext:async()=>++n>=3?{...context,organization_id:'other'}:context});
 await assert.rejects(execute(),{code:'authorization_context_changed'});assert.equal(calls.length,1);assert.equal(writes.filter(x=>x.role==='assistant').length,0);
});
test('gateway rejects already aborted before writing',async()=>{const {execute,calls,writes}=setup();const c=new AbortController();c.abort();await assert.rejects(execute({},c.signal),{code:'dialogue_interrupted'});assert.equal(calls.length,0);assert.equal(writes.length,0)});
test('legacy pair refuses missing editorial audit storage before provider execution',async()=>{
 const {execute,calls}=setup();await assert.rejects(execute({dialogue_turns:null}),{code:'audit_unavailable'});assert.equal(calls.length,0);
});
test('legacy parallel skips paid fallback under zero-cost policy',async()=>{
 const calls=[];const ids=['atlas-local','gemini','openai'];
 const registry=new Map(ids.map(id=>[id,{execute:async()=>{calls.push(id);if(id==='gemini')throw Object.assign(Error('unavailable'),{code:'provider_unavailable'});return{provider:id,model:id,text:id,tool_calls:[]};}}]));
 const router=createIntelligenceRouter({providers:ids.map(id=>({id,configured:true,verified:true,capabilities:['generation'],profiles:['balanced']}))});
 const store={createConversation:async()=>({id:'c'}),appendMessage:async()=>{},listMessages:async()=>[{role:'user',content:{text:'hello'}}],startRequest:async()=>({id:'r'}),failRequest:async()=>{}};
 const gateway=createIntelligenceGateway({router,registry,council:createCouncilOrchestrator({registry}),store,authorizeContext:async()=>context,costPolicy:{enforce_zero_cost:true,zero_cost_providers:['atlas-local','gemini']}});
 await assert.rejects(gateway.execute({context,request:{message:'hello',mode:'council'}}),{code:'provider_unavailable'});
 assert.ok(!calls.includes('openai'));
});
