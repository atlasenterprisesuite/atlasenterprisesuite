import { createSunoAudioClient } from './suno_audio.mjs';

const permissionFor={
  status:'creator.read', audio:'creator.read',
  usage:'creator.manage_providers', alignment:'creator.generate'
};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const clipPattern=/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const err=(code,status)=>Object.assign(new Error(code),{code,status});
const permitted=(ctx,permission)=>Array.isArray(ctx?.permissions) &&
  (ctx.permissions.includes(permission)||ctx.permissions.includes('creator.admin'));

function parseBinding(config){
  if(typeof config?.apiKey!=='string'||!/^sk_live_[A-Za-z0-9_-]+$/.test(config.apiKey)||
    !uuid.test(config.ownerUserId??'')||!uuid.test(config.organizationId??''))return null;
  const ids=typeof config.clipIds==='string'&&config.clipIds.trim()!==''?
    config.clipIds.split(',').map(s=>s.trim()):[];
  if(ids.length>50||ids.some(id=>!clipPattern.test(id))||new Set(ids).size!==ids.length)return null;
  return {...config,ids};
}

// First-party single-account pilot. No database, global catalog, or fabricated
// asset storage path. A later multi-account expansion must use trusted bindings.
export async function runCreatorSuno({action,ctx,config,clipId=null,consent=false,audit,fetchImpl=globalThis.fetch}){
  if(!Object.hasOwn(permissionFor,action)||!permitted(ctx,permissionFor[action]))throw err('suno_not_authorized',403);
  const binding=parseBinding(config);
  if(!binding){
    if(action==='status')return {configured:false,clip_ids:[],generation_available:false};
    throw err('suno_unconfigured',503);
  }
  if(ctx.userId!==binding.ownerUserId||ctx.orgId!==binding.organizationId)throw err('suno_not_authorized',403);
  if(action==='status')return {configured:true,clip_ids:binding.ids,generation_available:false};
  if(action!=='usage'&&(!clipPattern.test(typeof clipId==='string'?clipId:'')||!binding.ids.includes(clipId)))throw err('suno_not_authorized',403);
  if(action==='alignment'&&consent!==true)throw err('suno_consent_required',422);
  if(typeof audit!=='function')throw err('suno_audit_unavailable',503);
  try{await audit({action,clip_id:action==='usage'?null:clipId});}
  catch{throw err('suno_audit_unavailable',503);}
  const expectedAction={usage:'account.usage',audio:'audio.read',alignment:'audio.alignment'}[action];
  const client=createSunoAudioClient({apiKey:binding.apiKey,fetchImpl,
    authorize:({action,clipId:actualId})=>action===expectedAction&&actualId===(expectedAction==='account.usage'?null:clipId)});
  try{
    if(action==='usage')return await client.getUsage();
    if(action==='audio')return await client.getAudio(clipId);
    return await client.getAlignment(clipId,{consent:true});
  }catch{
    throw err('suno_provider_unavailable',502);
  }
}
