import {normalizeAgentContext} from './agentic-core.mjs';
import {evaluateEmergencyFallbackPolicy,evaluateIntelligenceCostPolicy} from './cost-policy.mjs';
import {buildSovereignBrainInstructions} from './sovereign-brain-prompt.mjs';
import {MEGAORCHESTRATOR_TASK_TYPES} from './task-routing.mjs';
import {PROVIDER_IDS} from './provider-defaults.mjs';

export const INTELLIGENCE_CAPABILITIES=Object.freeze(['generation','reasoning']);
export const REASONING_PROFILES=Object.freeze({fast:Object.freeze({id:'fast'}),balanced:Object.freeze({id:'balanced'}),deep:Object.freeze({id:'deep'})});
export const INTELLIGENCE_PROVIDER_IDS=Object.freeze([...PROVIDER_IDS]);
export const INTELLIGENCE_MODES=Object.freeze(['auto',...INTELLIGENCE_PROVIDER_IDS,'council']);

function fail(code,status=400,details={}){return Object.assign(new Error(code),{code,status,...details});}
function has(context,permission){return Array.isArray(context?.permissions)&&(context.permissions.includes(permission)||context.permissions.includes('*'));}
function supports(provider,intent,capabilities){return provider?.configured===true&&provider?.verified===true&&capabilities.every(c=>provider.capabilities?.includes(c))&&provider.profiles?.includes(intent);}

export function normalizeIntelligenceRequest(input={}){
  const module=String(input.module||'atlas').trim()||'atlas';
  const intent=String(input.intent||'balanced').trim();
  const mode=String(input.mode||'auto').trim();
  const message=String(input.message||'').trim();
  if(!message)throw fail('invalid_input',400,{field:'message'});
  const dialogue_turns=input.dialogue_turns??null;
  const dialogue_id=input.dialogue_id??null;
  if(dialogue_id!==null&&(typeof dialogue_id!=='string'||!(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(dialogue_id))))throw fail('invalid_dialogue_id',400);
  if(dialogue_turns!==null&&(mode!=='council'||![2,4].includes(dialogue_turns)))throw fail('invalid_dialogue_turns',400);
  if(!Object.hasOwn(REASONING_PROFILES,intent))throw fail('invalid_input',400,{field:'intent'});
  if(!INTELLIGENCE_MODES.includes(mode))throw fail('invalid_input',400,{field:'mode'});
  const capabilities_requested=Array.isArray(input.capabilities_requested)&&input.capabilities_requested.length?[...new Set(input.capabilities_requested.map(String))]:['generation'];
  for(const capability of capabilities_requested)if(!INTELLIGENCE_CAPABILITIES.includes(capability))throw fail('capability_unavailable',409,{capability});
  const task=input.task===undefined||input.task===null?null:String(input.task).trim();
  if(task!==null&&!MEGAORCHESTRATOR_TASK_TYPES.includes(task))throw fail('invalid_input',400,{field:'task'});
  return Object.freeze({module,intent,mode,message,task,dialogue_turns,dialogue_id,capabilities_requested,conversation_id:input.conversation_id?String(input.conversation_id):null,client_metadata:input.client_metadata&&typeof input.client_metadata==='object'?structuredClone(input.client_metadata):{},legacy_context:input.legacy_context?String(input.legacy_context).slice(0,12000):''});
}

export function createIntelligenceRouter({providers=[],allowedProviders=[],preferredProviders=[],taskRouting=null,costPolicy=null}={}){
  const ordered=[...providers].filter(p=>INTELLIGENCE_PROVIDER_IDS.includes(p?.id));
  const allowedSet=Array.isArray(allowedProviders)&&allowedProviders.length?new Set(allowedProviders.filter(id=>INTELLIGENCE_PROVIDER_IDS.includes(id))):null;
  const preferredSet=new Set(Array.isArray(preferredProviders)?preferredProviders.filter(id=>INTELLIGENCE_PROVIDER_IDS.includes(id)):[]);
  const autoOrdered=[...ordered.filter(p=>preferredSet.has(p?.id)),...ordered.filter(p=>!preferredSet.has(p?.id))];
  const allowed=provider=>!allowedSet||allowedSet.has(provider?.id);
  // Task-ordered candidates (§3.1.1 + Addendum B cost routing): the benchmark primary
  // first, then the secondary, then the remaining compatible providers cheapest-first.
  // Without a task, the previous fixed-order behavior is preserved.
  const taskOrdered=(compatible,task,intent,capabilities)=>{
    if(!task||!taskRouting||typeof taskRouting.resolveTaskRoute!=='function')return compatible;
    const resolved=taskRouting.resolveTaskRoute({task,providers:compatible,costPolicy:costPolicy||{},intent,capabilities_requested:capabilities});
    const byId=new Map(compatible.map(p=>[p.id,p]));
    return resolved.providers.map(id=>byId.get(id)).filter(Boolean);
  };
  return Object.freeze({
    route({mode='auto',intent='balanced',capabilities_requested=['generation'],task=null}={}){
      if(!INTELLIGENCE_MODES.includes(mode))throw fail('invalid_input',400,{field:'mode'});
      if(!Object.hasOwn(REASONING_PROFILES,intent))throw fail('invalid_input',400,{field:'intent'});
      if(task!==null&&task!==undefined&&!MEGAORCHESTRATOR_TASK_TYPES.includes(task))throw fail('invalid_input',400,{field:'task'});
      const capabilities=[...capabilities_requested];
      if(mode==='council'){
        const compatible=ordered.filter(p=>allowed(p)&&supports(p,intent,capabilities));
        if(compatible.length<2)throw fail('capability_unavailable',503,{mode:'council',minimum_providers:2});
        const ranked=taskOrdered(compatible,task,intent,capabilities);
        // The council runs the first two ranked providers; the rest are fallback
        // candidates if one member fails (§3.1.3). Running every compatible provider
        // in parallel was wasteful and made paid council unbounded.
        return Object.freeze({mode:'council',task:task||null,providers:ranked.slice(0,2).map(p=>p.id),fallback_providers:ranked.slice(2).map(p=>p.id),provider:ranked[0].id,profile:intent,capabilities,fallback_used:false,reason:task?'council_task_routing':'council_verified_capability_match'});
      }
      if(mode!=='auto'){
        if(allowedSet&&!allowedSet.has(mode))throw fail('provider_not_allowed',403,{provider:mode});
        const selected=ordered.find(p=>p.id===mode);
        if(!selected||selected.configured!==true)throw fail('provider_not_configured',503,{provider:mode});
        if(!supports(selected,intent,capabilities))throw fail(selected.verified===true?'capability_unavailable':'provider_unavailable',503,{provider:mode});
        return Object.freeze({mode,task:task||null,providers:[selected.id],provider:selected.id,profile:intent,capabilities,fallback_used:false,reason:'explicit_provider'});
      }
      const configured=autoOrdered.filter(p=>allowed(p)&&p?.configured===true);
      if(!configured.length)throw fail('provider_not_configured',503);
      const compatible=autoOrdered.filter(p=>allowed(p)&&supports(p,intent,capabilities));
      if(!compatible.length)throw fail('capability_unavailable',503);
      const ranked=taskOrdered(compatible,task,intent,capabilities);
      const selected=ranked[0];
      const originalIndex=ordered.findIndex(p=>p?.id===selected.id);
      const preferred=preferredSet.has(selected.id);
      return Object.freeze({
        mode:'auto',
        task:task||null,
        providers:[selected.id],
        provider:selected.id,
        fallback_providers:ranked.slice(1).map(p=>p.id),
        profile:intent,
        capabilities,
        fallback_used:preferred?false:originalIndex>0,
        reason:task?'auto_task_routing':preferred?'auto_zero_cost_verified_provider':originalIndex>0?'auto_fallback_to_verified_provider':'auto_primary_verified_provider'
      });
    },
  });
}

export function normalizeIntelligenceError(error){
  if(error?.code)return {code:error.code,status:Number(error.status)||500,trace_id:error.trace_id||null};
  if(Number(error?.status)===429)return {code:'provider_rate_limited',status:429,trace_id:null};
  if(Number(error?.status)>=500)return {code:'provider_unavailable',status:502,trace_id:null};
  return {code:'internal_error',status:500,trace_id:null};
}

export async function reauthorizeIntelligenceContext(principal,authorizeContext){
  if(typeof authorizeContext!=='function')return principal;
  principal=normalizeAgentContext(principal);
  const current=normalizeAgentContext(await authorizeContext());
  if(current.organization_id!==principal.organization_id||current.user_id!==principal.user_id)throw fail('authorization_context_changed',403);
  if(!has(current,'intelligence.use'))throw fail('permission_denied',403);
  const unchanged=(before,after)=>before.length===after.length&&before.every(value=>after.includes(value));
  if(!unchanged(principal.permissions,current.permissions)||!unchanged(principal.roles,current.roles))throw fail('authorization_context_changed',403);
  return Object.freeze({...current,session_id:principal.session_id,request_id:principal.request_id});
}

export function createIntelligenceGateway({router,provider,registry,council,store,costPolicy,toolGateway,authorizeContext,classifier,clock=Date.now}={}){
  if(!router||!store||(!provider&&!registry))throw new TypeError('gateway_dependencies_required');
  const effectiveCostPolicy=costPolicy||{allowed_providers:[],allow_paid_single:false,allow_council:false,zero_cost_providers:[],enforce_zero_cost:true};
  return Object.freeze({async execute({context,request,signal}){
    let principal=normalizeAgentContext(context);
    const reauthorize=async()=>{
      principal=await reauthorizeIntelligenceContext(principal,authorizeContext);
    };
    if(!has(principal,'intelligence.use'))throw fail('permission_denied',403);
    const normalized=normalizeIntelligenceRequest(request);
    // Deterministic classifier (§3, step 1; Addendum B.2.1): fills the task when the
    // caller did not give one, and escalates write actions to council instead of
    // letting a single provider decide alone.
    let classification=null;
    let effectiveMode=normalized.mode;
    let effectiveTask=normalized.task;
    if((effectiveTask===null||effectiveTask===undefined)&&typeof classifier==='function'){
      classification=classifier({message:normalized.message,module:normalized.module,intent:normalized.intent,capabilities_requested:normalized.capabilities_requested});
      effectiveTask=classification.task;
      if(classification.escalate_to_council&&effectiveMode==='auto')effectiveMode='council';
    }
    let route;
    if(normalized.dialogue_turns!==null){
      if(effectiveCostPolicy.dialogue_enabled!==true||typeof authorizeContext!=='function')throw fail('dialogue_disabled',403);
      if(signal?.aborted)throw fail('dialogue_interrupted',409);
      // Explicit provider routing eliminates fallback and refuses unverified adapters.
      const pair=['openai','gemini'].map(mode=>router.route({...normalized,mode,task:effectiveTask}));
      route=Object.freeze({...pair[0],mode:'council',providers:['openai','gemini'],fallback_providers:[],reason:'explicit_dialogue'});
      const zero=evaluateIntelligenceCostPolicy({mode:'council',providers:route.providers,policy:effectiveCostPolicy});
      if(effectiveCostPolicy.enforce_zero_cost!==true||zero.decision!=='allow'||zero.estimated_automatic_cost_usd!==0)throw fail('dialogue_zero_cost_required',403);
    }else route=router.route({...normalized,mode:effectiveMode,task:effectiveTask});
    const costDecision=evaluateIntelligenceCostPolicy({mode:route.mode,providers:route.providers,policy:effectiveCostPolicy});
    if(costDecision.decision==='deny')throw fail(costDecision.reason||'cost_policy_denied',403,{cost_decision:costDecision});
    if(costDecision.decision==='approval_required')throw fail('cost_approval_required',409,{cost_decision:costDecision});
    const persistentDialogue=normalized.dialogue_turns!==null;
    if(persistentDialogue&&!['beginDialogue','appendDialogueTurn','finishDialogue','cancelDialogue','assertDialogueActive'].every(k=>typeof store[k]==='function'))throw fail('dialogue_storage_unavailable',503);
    const trace_id=persistentDialogue&&normalized.dialogue_id?normalized.dialogue_id:crypto.randomUUID();
    const started=clock();
    let conversation,telemetry;
    try{
      if(persistentDialogue){
        const opened=await store.beginDialogue({context:principal,trace_id,conversation_id:normalized.conversation_id,module:normalized.module,intent:normalized.intent,capabilities_requested:normalized.capabilities_requested,message:normalized.message,turns:normalized.dialogue_turns});
        conversation=opened?.conversation;telemetry=opened?.request;
        if(!conversation?.id||!telemetry?.id)throw fail('dialogue_storage_unavailable',503);
      }else{
      conversation=normalized.conversation_id?await store.getConversation({context:principal,id:normalized.conversation_id}):await store.createConversation({context:principal,module:normalized.module,title:normalized.message.slice(0,80)});
      await store.appendMessage({context:principal,conversation_id:conversation.id,role:'user',content:{text:normalized.message},trace_id});
      telemetry=await store.startRequest({context:principal,trace_id,conversation_id:conversation.id,module:normalized.module,intent:normalized.intent,capabilities_requested:normalized.capabilities_requested});
      }
      const messages=await store.listMessages({context:principal,conversation_id:conversation.id,limit:50});
      const history=messages.map(m=>({role:m.role,content:m.content?.text??m.content}));
      if(normalized.legacy_context)history.push({role:'user',content:`Current ATLAS context:\n${normalized.legacy_context}`});
      const instructions=buildSovereignBrainInstructions({module:normalized.module,mode:route.mode,intent:normalized.intent,responsePreferences:normalized.client_metadata.response_preferences});
      let result,executionRoute=route,executionCostDecision=costDecision;
      let fallbackAttempts=[];
      if(route.mode==='council'){
        if(!council)throw fail('capability_unavailable',503,{mode:'council'});
        await reauthorize();
        const strategy=normalized.dialogue_turns!==null?'dialogue':council.editorialEnabled===true&&route.providers.length===2&&route.providers.includes('openai')&&route.providers.includes('gemini')&&!(route.fallback_providers||[]).length?'editorial':'parallel';
        if(strategy==='editorial'&&typeof store.appendAuditEvent!=='function')throw fail('audit_unavailable',503,{strategy});
        const safeFallbacks=(route.fallback_providers||[]).filter(id=>evaluateIntelligenceCostPolicy({mode:'council',providers:[...route.providers,id],policy:effectiveCostPolicy}).decision==='allow');
        result=await council.execute({providerIds:route.providers,fallbackProviderIds:safeFallbacks,context:principal,route,instructions,input:history,max_output_tokens:3000,strategy,authorizeTurn:async()=>{await reauthorize();if(persistentDialogue)await store.assertDialogueActive({context:principal,trace_id});return principal;},signal,...(strategy==='dialogue'?{dialogue_turns:normalized.dialogue_turns,costPolicy:effectiveCostPolicy,onTurn:turn=>store.appendDialogueTurn({context:principal,trace_id,turn})}:{})});
        // The audit route reports the providers that actually contributed, not the
        // planned set: after a council fallback the contributor list differs.
        executionRoute=Object.freeze({
          ...executionRoute,
          providers:[...new Set(result.contributions.map(item=>item.provider))],
          provider:result.contributions[0]?.provider||executionRoute.provider,
          fallback_used:result.fallback_used||executionRoute.fallback_used,
          reason:result.fallback_used?'council_fallback_after_provider_failure':executionRoute.reason,
        });
        if(result.fallback_used)fallbackAttempts=result.fallback_attempts||[];
      }else{
        const candidates=route.mode==='auto'
          ?[route.providers[0],...(Array.isArray(route.fallback_providers)?route.fallback_providers:[])]
          :[route.providers[0]];
        let lastRetryableError=null,lastBlockingError=null;
        for(let index=0;index<candidates.length;index+=1){
          const providerId=candidates[index];
          await reauthorize();
          let candidateCost=index===0
            ?costDecision
            :evaluateIntelligenceCostPolicy({mode:'auto',providers:[providerId],policy:effectiveCostPolicy});
          let emergencyReservation=null;
          let emergencyFallback=false;
          if(candidateCost.decision!=='allow'){
            const emergency=index>0&&route.mode==='auto'
              ?evaluateEmergencyFallbackPolicy({provider:providerId,policy:effectiveCostPolicy})
              :{decision:'deny',reason:'emergency_fallback_not_applicable'};
            if(emergency.decision!=='allow'){
              fallbackAttempts.push({provider:providerId,outcome:candidateCost.decision,reason:candidateCost.reason,emergency_reason:emergency.reason});
              continue;
            }
            if(typeof store.reserveEmergencyBudget!=='function'){
              lastBlockingError=fail('emergency_budget_unavailable',503,{provider:providerId});
              fallbackAttempts.push({provider:providerId,outcome:'emergency_budget_unavailable'});
              continue;
            }
            const reservation=await store.reserveEmergencyBudget({
              context:principal,
              trace_id,
              provider:providerId,
              reserve_usd:emergency.reserve_usd,
              daily_budget_usd:emergency.daily_budget_usd
            });
            if(reservation?.allowed!==true){
              const reason=String(reservation?.reason||'emergency_daily_budget_exhausted');
              lastBlockingError=fail('emergency_budget_exhausted',429,{provider:providerId,budget_reason:reason});
              fallbackAttempts.push({provider:providerId,outcome:'emergency_budget_denied',reason});
              continue;
            }
            emergencyReservation=reservation;
            emergencyFallback=true;
            candidateCost={...emergency,estimated_automatic_cost_usd:Number(emergency.reserve_usd)};
          }
          const adapter=registry?.get(providerId)||provider;
          if(!adapter){
            if(index===0)throw fail('provider_not_configured',503,{provider:providerId});
            fallbackAttempts.push({provider:providerId,outcome:'provider_not_configured'});
            continue;
          }
          const candidateRoute=Object.freeze({
            ...route,
            providers:[providerId],
            provider:providerId,
            fallback_used:index>0||route.fallback_used,
            reason:emergencyFallback?'runtime_emergency_fallback_after_provider_failure':index>0?'runtime_fallback_after_provider_failure':route.reason
          });
          const maxOutputTokens=emergencyFallback
            ?Math.max(64,Math.min(3000,Number(effectiveCostPolicy.emergency_openai_max_output_tokens)||512))
            :3000;
          try{
            result=await adapter.execute({context:principal,route:candidateRoute,instructions,input:history,max_output_tokens:maxOutputTokens});
            executionRoute=candidateRoute;
            executionCostDecision=candidateCost;
            fallbackAttempts.push({
              provider:providerId,
              outcome:'completed',
              ...(emergencyReservation?{emergency:true,reservation_id:emergencyReservation.reservation_id||null,reserved_usd:Number(emergencyReservation.reserved_usd||candidateCost.reserve_usd||0)}:{})
            });
            break;
          }catch(error){
            const code=normalizeIntelligenceError(error).code;
            fallbackAttempts.push({provider:providerId,outcome:code,...(emergencyFallback?{emergency:true}:{})});
            if(route.mode!=='auto'||!['provider_unavailable','provider_rate_limited'].includes(code))throw error;
            lastRetryableError=error;
          }
        }
        if(!result){
          if(lastBlockingError)throw lastBlockingError;
          if(lastRetryableError)throw lastRetryableError;
          throw fail('provider_unavailable',502,{fallback_attempts:fallbackAttempts});
        }
      }
      await reauthorize();
      if(normalized.dialogue_turns!==null&&signal?.aborted)throw fail('dialogue_interrupted',409);
      const proposals=toolGateway?toolGateway.evaluate({proposals:result.tool_calls||[],context:principal}):{accepted:[],approval_required:[],denied:[]};
      if(result.strategy==='editorial'){
        if(!result.review||typeof store.appendAuditEvent!=='function')throw fail('audit_unavailable',503,{strategy:'editorial'});
        await store.appendAuditEvent({context:principal,action:'intelligence.council.editorial.reviewed',record_id:telemetry.id,data:{trace_id,conversation_id:conversation.id,request_id:telemetry.id,strategy:'editorial',providers:executionRoute.providers,review:String(result.review)}});
      }
      const latency=Math.max(0,clock()-started);
      const automaticApiCostUsd=Number.isFinite(executionCostDecision.estimated_automatic_cost_usd)?executionCostDecision.estimated_automatic_cost_usd:null;
      const routing={mode:executionRoute.mode,task:executionRoute.task||null,classification,providers:executionRoute.providers,profile:executionRoute.profile,fallback_used:executionRoute.fallback_used,reason:executionRoute.reason,cost_decision:executionCostDecision.reason,automatic_api_cost_usd:automaticApiCostUsd,fallback_attempts:fallbackAttempts,strategy:result.strategy||null,...(result.strategy==='dialogue'?{turn_count:result.contributions.length}:{})};
      if(persistentDialogue){await store.finishDialogue({context:principal,trace_id,usage:{...(result.usage||{}),atlas_routing:routing},latency_ms:latency});}else{
      await store.appendMessage({context:principal,conversation_id:conversation.id,role:'assistant',content:{text:result.text,routing,synthesis:result.synthesis||null,collaboration:result.strategy?{strategy:result.strategy,review_present:Boolean(result.review)}:null,contributions:result.contributions?.map(item=>({provider:item.provider,model:item.model,role:item.role||null,...(result.strategy==='dialogue'?{turn:item.turn,listener:item.listener}:{})}))||[]},provenance:result.provenance||[],trace_id});
      await store.completeRequest({context:principal,id:telemetry.id,provider:result.provider,model:result.model,capabilities_used:result.capabilities_used||route.capabilities,usage:{...(result.usage||{}),atlas_routing:routing},latency_ms:latency});
      }
      return {request_id:principal.request_id,trace_id,conversation_id:conversation.id,status:'completed',output:result.text,provider:result.provider,providers:executionRoute.providers,model:result.model,mode:executionRoute.mode,task:executionRoute.task||null,classification,profile:executionRoute.profile,strategy:result.strategy||null,fallback_used:executionRoute.fallback_used,synthesis:result.synthesis||null,capabilities_used:result.capabilities_used||executionRoute.capabilities,tools_used:[],tool_proposals:proposals,contributions:result.contributions?.map(item=>(result.strategy==='editorial'?{provider:item.provider,model:item.model,role:item.role||null}:{provider:item.provider,model:item.model,role:item.role||null,text:item.text,...(result.strategy==='dialogue'?{turn:item.turn,listener:item.listener}:{})}))||[],sources:result.provenance||[],usage:result.usage||{},latency,automatic_api_cost_usd:automaticApiCostUsd,execution_state:'completed'};
    }catch(error){
      const normalizedError=normalizeIntelligenceError(error),latency=Math.max(0,clock()-started);
      if(telemetry?.id&&persistentDialogue)await store.cancelDialogue({context:principal,trace_id,reason:normalizedError.code}).catch(()=>{});
      else if(telemetry?.id)await store.failRequest({context:principal,id:telemetry.id,error_code:normalizedError.code,latency_ms:latency}).catch(()=>{});
      throw Object.assign(new Error(normalizedError.code),{...normalizedError,trace_id});
    }
  }});
}
