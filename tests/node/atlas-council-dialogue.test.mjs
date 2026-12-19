import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCouncilOrchestrator} from '../../supabase/functions/atlas-copilot/council-orchestrator.mjs';
const policy={enforce_zero_cost:true,zero_cost_providers:['openai','gemini']};
const context={organization_id:'org-a',user_id:'user-a',permissions:['intelligence.use']};
function setup(overrides={}){
  const calls=[];
  const registry=new Map(['openai','gemini'].map(id=>[id,{execute:async arg=>{
    calls.push({id,...arg});
    return {provider:id,model:id+'-test',text:overrides.text??'turn '+calls.length,tool_calls:overrides.tools??[],usage:{output_tokens:3}};
  }}]));
  const council=createCouncilOrchestrator({registry});
  const args={strategy:'dialogue',providerIds:['openai','gemini'],context,route:{profile:'balanced',capabilities:['generation']},instructions:'ATLAS',input:[{role:'user',content:'Discuss evidence.'}],dialogue_turns:4,costPolicy:policy,authorizeTurn:async()=>context,...overrides.args};
  return {calls,run:()=>council.execute(args)};
}
test('alternates exactly four turns and forwards prior contributions as data',async()=>{
  const {calls,run}=setup();const r=await run();
  assert.deepEqual(calls.map(x=>x.id),['openai','gemini','openai','gemini']);
  assert.ok(calls.every(x=>x.max_output_tokens===512));
  assert.match(JSON.stringify(calls[2].input),/turn 2/);
  assert.deepEqual(r.contributions.map(x=>[x.turn,x.provider,x.listener]),[[1,'openai','gemini'],[2,'gemini','openai'],[3,'openai','gemini'],[4,'gemini','openai']]);
  assert.equal(r.strategy,'dialogue');assert.equal(r.tool_calls.length,0);
  assert.equal(r.usage.by_provider.openai.output_tokens,6);
});
for(const [name,args,code] of [
 ['blocks excessive turns',{dialogue_turns:5},'invalid_dialogue_turns'],
 ['requires exact pair',{providerIds:['openai','bedrock']},'invalid_dialogue_providers'],
 ['rejects paid route',{costPolicy:{enforce_zero_cost:false,allow_council:true}},'dialogue_zero_cost_required'],
 ['requires fresh authorization',{authorizeTurn:undefined},'dialogue_authorization_required'],
 ['rejects oversized history',{input:[{role:'user',content:'x'.repeat(25000)}]},'dialogue_context_limit']
])test(name,async()=>{const {run,calls}=setup({args});await assert.rejects(run(),{code});assert.equal(calls.length,0)});
test('loop breaker stops repeated contributions',async()=>{const {run,calls}=setup({text:'repeat'});await assert.rejects(run(),{code:'dialogue_loop_detected'});assert.equal(calls.length,2)});
test('denies model tool proposals',async()=>{const {run,calls}=setup({tools:[{tool_name:'write'}]});await assert.rejects(run(),{code:'dialogue_tool_proposal_denied'});assert.equal(calls.length,1)});
test('stops on revoked permission between turns',async()=>{let checks=0;const {run,calls}=setup({args:{authorizeTurn:async()=>++checks===1?context:{...context,permissions:[]}}});await assert.rejects(run(),{code:'dialogue_authorization_changed'});assert.equal(calls.length,1)});
test('stops on cross-tenant authorization',async()=>{const {run,calls}=setup({args:{authorizeTurn:async()=>({...context,organization_id:'org-b'})}});await assert.rejects(run(),{code:'dialogue_authorization_changed'});assert.equal(calls.length,0)});
test('cancellation prevents any subsequent provider call',async()=>{const ac=new AbortController();let checks=0;const {run,calls}=setup({args:{signal:ac.signal,authorizeTurn:async()=>{if(++checks===2)ac.abort();return context;}}});await assert.rejects(run(),{code:'dialogue_interrupted'});assert.equal(calls.length,1)});
test('editorial rejects changed tenant before reviewer sees draft',async()=>{
  let checks=0;const calls=[];
  const registry=new Map(['openai','gemini'].map(id=>[id,{execute:async()=>{calls.push(id);return {provider:id,text:id==='openai'?'Draft':JSON.stringify({review:'Review',final:'Final'}),finish_reason:'STOP'};}}]));
  const council=createCouncilOrchestrator({registry});
  await assert.rejects(council.execute({strategy:'editorial',providerIds:['openai','gemini'],context,input:[{role:'user',content:'hello'}],authorizeTurn:async()=>++checks===1?context:{...context,organization_id:'other'}}),{code:'dialogue_authorization_changed'});
  assert.deepEqual(calls,['openai']);
});
test('editorial cancellation prevents Gemini receiving an interrupted draft',async()=>{
  const ac=new AbortController();const calls=[];
  const registry=new Map([['openai',{execute:async()=>{calls.push('openai');ac.abort();return{provider:'openai',text:'Draft'};}}],['gemini',{execute:async()=>{calls.push('gemini');throw Error('unexpected');}}]]);
  await assert.rejects(createCouncilOrchestrator({registry}).execute({strategy:'editorial',providerIds:['openai','gemini'],context,input:[{role:'user',content:'hello'}],signal:ac.signal}),{code:'dialogue_interrupted'});
  assert.deepEqual(calls,['openai']);
});
