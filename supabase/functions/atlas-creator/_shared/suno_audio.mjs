// Server-side Suno v0 adapter, limited to endpoints in the supplied account reference.
// Intentionally not registered as a video provider or generation engine.
const BASE = 'https://api.suno.com/v0';
const audioStates = new Set(['submitted','queued','streaming','complete','error']);
const alignmentStates = new Set(['processing','complete','unavailable']);
const MAX_BYTES=256*1024;
const object = v => v!==null && typeof v==='object' && !Array.isArray(v);
const nonnegative = n => Number.isSafeInteger(n) && n>=0;
const invalid = () => { throw new Error('suno_invalid_response'); };
const ensureId=id=>{
  if (typeof id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id)) throw new Error('suno_invalid_clip_id');
  return id;
};
const safeSongUrl = value => {
  if(typeof value!=='string') return null;
  try {
    const u=new URL(value);
    return u.protocol==='https:' && !u.username && !u.password && !u.port &&
      (u.hostname==='suno.com'||u.hostname==='www.suno.com') ? u.href:null;
  } catch {return null;}
};
async function boundedJson(response){
  const reader=response.body?.getReader();
  if(!reader) invalid();
  const chunks=[];let count=0;
  try{
    for(;;){
      const {value,done}=await reader.read();
      if(done) break;
      count+=value.byteLength;
      if(count>MAX_BYTES){await reader.cancel();invalid();}
      chunks.push(value);
    }
    const bytes=new Uint8Array(count);let offset=0;
    for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
    const result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if(!object(result)) invalid();
    return result;
  }catch{invalid();}finally{reader.releaseLock();}
}
function metered(value){
  if(!object(value)) invalid();
  const result={};
  for(const [field,keys] of [['limits',['per_day','per_month','per_lifetime']],['usage',['daily','monthly','lifetime']]]){
    if(value[field]===undefined)continue;
    if(!object(value[field]))invalid();
    result[field]={};
    for(const key of keys)if(value[field][key]!==undefined){
      if(!nonnegative(value[field][key]))invalid();
      result[field][key]=value[field][key];
    }
  }
  return result;
}
export function createSunoAudioClient({apiKey,authorize,fetchImpl=globalThis.fetch}={}){
  if(typeof apiKey!=='string'||!/^sk_live_[A-Za-z0-9_-]+$/.test(apiKey))throw new Error('suno_unconfigured');
  if(typeof authorize!=='function'||typeof fetchImpl!=='function')throw new Error('suno_unconfigured');
  async function get(action,path,clipId=null){
    // Caller must use the existing tenant/asset authorization; absence is denial.
    if(await authorize({action,clipId})!==true)throw new Error('suno_not_authorized');
    let response;
    try{
      response=await fetchImpl(BASE+path,{method:'GET',headers:{Authorization:'Bearer '+apiKey,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)});
    }catch{throw new Error('suno_transport_error');}
    if(!response.ok){
      await response.body?.cancel();
      throw new Error('suno_http_'+response.status);
    }
    return boundedJson(response);
  }
  return Object.freeze({
    async getUsage(){
      const data=await get('account.usage','/account/usage');
      if(typeof data.plan_id!=='string'||!Array.isArray(data.features)||!data.features.every(v=>typeof v==='string')||!object(data.metered_features))invalid();
      const metered_features=Object.fromEntries(Object.entries(data.metered_features).map(([k,v])=>[k,metered(v)]));
      return {plan_id:data.plan_id,features:data.features,metered_features,...(data.total_usage===undefined?{}:{total_usage:metered(data.total_usage)})};
    },
    async getAudio(id){
      ensureId(id);
      const data=await get('audio.read','/audio/'+id,id);
      if(data.id!==id||!audioStates.has(data.status)||typeof data.created_at!=='string')invalid();
      // Do not expose arbitrary provider metadata, raw errors, or external cover URLs.
      return {id,status:data.status,title:typeof data.title==='string'?data.title:null,created_at:data.created_at,song_url:safeSongUrl(data.song_url)};
    },
    async getAlignment(id,{consent=false}={}){
      ensureId(id);
      // This GET may start a separate provider model run.
      if(consent!==true)throw new Error('suno_consent_required');
      const data=await get('audio.alignment','/audio/'+id+'/lyrics-alignment',id);
      if(data.audio_id!==id||!alignmentStates.has(data.status)||!Array.isArray(data.words))invalid();
      const words=data.words.map(w=>{
        if(!object(w)||typeof w.word!=='string'||!Number.isFinite(w.start_s)||!Number.isFinite(w.end_s)||w.start_s<0||w.end_s<w.start_s||typeof w.success!=='boolean'||!Number.isFinite(w.p_align)||w.p_align<0||w.p_align>1)invalid();
        return {word:w.word,start_s:w.start_s,end_s:w.end_s,success:w.success,p_align:w.p_align};
      });
      return {audio_id:id,status:data.status,words};
    }
  });
}
