function fail(code,status=500,details={}){return Object.assign(new Error(code),{code,status,...details});}
const LABEL=Object.freeze({'atlas-local':'ATLAS Local',openai:'OpenAI',bedrock:'OpenAI on Amazon Bedrock',gemini:'Gemini',anthropic:'Claude / Anthropic',grok:'Grok / xAI',deepseek:'DeepSeek',mistral:'Mistral',qwen:'Qwen','codex-sovereign':'Codex Sovereign','atlas-copilot-engineer':'Copilot Engineer'});
function reconcile(contributions){return contributions.map(item=>`### ${LABEL[item.provider]||item.provider}\n${item.text}`).join('\n\n');}
// The only participant the council accepts is the Copilot engineer agent (§3.1.5).
// A participant contribution goes through the same synthesis as the others and never
// counts toward the two-provider minimum, never decides routing or synthesis.
const PARTICIPANT_IDS=Object.freeze(['atlas-copilot-engineer']);
export function createCouncilOrchestrator({registry,synthesizer,participants}={}){
  if(!registry)throw new TypeError('council_registry_required');
  const participantEntries=Object.entries(participants||{}).filter(([id])=>PARTICIPANT_IDS.includes(id));
  async function runProvider(id, councilProviders, {context,route,instructions,input,max_output_tokens}){
    const adapter=typeof registry.get==='function'?registry.get(id):registry[id];
    if(!adapter)throw fail('provider_not_configured',503,{provider:id});
    return adapter.execute({context,route:{...route,mode:'council',providers:[...councilProviders],provider:id},instructions,input,max_output_tokens});
  }
  async function execute({providerIds=[],fallbackProviderIds=[],context,route,instructions,input,max_output_tokens=3000}={}){
    const ids=[...new Set(providerIds)];
    if(ids.length<2)throw fail('capability_unavailable',503,{minimum_providers:2});
    const settled=await Promise.allSettled(ids.map(async id=>runProvider(id,ids,{context,route,instructions,input,max_output_tokens})));
    const contributions=[];const failures=[];const fallbackAttempts=[];
    for(let i=0;i<settled.length;i++){
      const item=settled[i];
      if(item.status==='fulfilled')contributions.push({...item.value,provider:ids[i]});
      else failures.push({provider:ids[i],error:item.reason?.code||'provider_unavailable'});
    }
    // Fallback chain (§3.1.3): replace failed members with the next compatible
    // provider until the council reaches two contributions, within the retry budget
    // (one attempt per fallback candidate, in order).
    let fallback_used=false;
    for(const fallbackId of [...new Set(fallbackProviderIds)]) {
      if(contributions.length>=2)break;
      if(ids.includes(fallbackId))continue;
      try{
        const value=await runProvider(fallbackId,[...ids,fallbackId],{context,route,instructions,input,max_output_tokens});
        contributions.push({...value,provider:fallbackId});
        fallbackAttempts.push({provider:fallbackId,outcome:'completed'});
        fallback_used=true;
      }catch(error){
        const code=error?.code||'provider_unavailable';
        failures.push({provider:fallbackId,error:code});
        fallbackAttempts.push({provider:fallbackId,outcome:code});
      }
    }
    if(contributions.length<2)throw fail('provider_unavailable',502,{failures,fallback_attempts:fallbackAttempts});
    // Participants are additional contributions only: they run after the provider
    // minimum is met and never substitute a provider.
    const participants_included=[];
    for(const [participantId,runParticipant] of participantEntries){
      try{
        const value=await runParticipant({context,route,instructions,input,max_output_tokens});
        contributions.push({provider:participantId,model:value?.model||'copilot',text:value?.text||'',kind:'participant',usage:value?.usage||{},provenance:value?.provenance||[],tool_calls:value?.tool_calls||[]});
        participants_included.push(participantId);
      }catch(error){
        failures.push({provider:participantId,error:error?.code||'provider_unavailable',kind:'participant'});
      }
    }
    const usage={by_provider:Object.fromEntries(contributions.map(item=>[item.provider,item.usage||{}]))};
    const provenance=contributions.flatMap(item=>(item.provenance||[]).map(source=>({provider:item.provider,source})));
    const tool_calls=contributions.flatMap(item=>(item.tool_calls||[]).map(call=>({...call,provider:item.provider})));
    let synthesis=null;
    let text=reconcile(contributions);
    if(typeof synthesizer==='function'){
      synthesis=synthesizer({contributions,task:route?.task||null});
      text=synthesis.text;
    }
    // No `decision` field is ever set: the council output is contributions plus a
    // synthesis that marks unresolved parts, never a claimed consensus.
    return {provider:'atlas-council',model:null,text,contributions,failures,capabilities_used:[...(route?.capabilities||['generation'])],usage,provenance,tool_calls,synthesis,fallback_used,fallback_attempts:fallbackAttempts,participants_included};
  }
  return Object.freeze({execute});
}
