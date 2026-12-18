import { useEffect, useRef, useState } from 'react';
import {
  getCreatorSunoStatus, getCreatorSunoUsage, getCreatorSunoAudio, requestCreatorSunoAlignment,
  type CreatorSunoStatus, type CreatorSunoAudio, type CreatorSunoAlignment, type CreatorSunoUsage, type CreatorSunoMeter
} from '../../lib/creatorApi';

function UsageWindow({label,meter}:{label:string;meter:CreatorSunoMeter}) {
  const windows = [
    ['Día',meter.usage?.daily,meter.limits?.per_day],
    ['Mes',meter.usage?.monthly,meter.limits?.per_month],
    ['Total',meter.usage?.lifetime,meter.limits?.per_lifetime]
  ] as const;
  return <li><strong>{label}</strong><ul>{windows.filter(([,used,max])=>used!==undefined||max!==undefined).map(([name,used,max])=><li key={name}>{name}: {used??'No reportado'} / {max??'No reportado'}</li>)}</ul></li>;
}

export function SunoLibraryPanel() {
  const [status, setStatus] = useState<CreatorSunoStatus | null>(null);
  const [clip, setClip] = useState('');
  const [audio, setAudio] = useState<CreatorSunoAudio | null>(null);
  const [usage, setUsage] = useState<CreatorSunoUsage | null>(null);
  const [alignment, setAlignment] = useState<CreatorSunoAlignment | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const current = useRef<AbortController|null>(null);
  useEffect(() => () => { current.current?.abort(); current.current=null; }, []);
  const action = async (work: (signal: AbortSignal) => Promise<() => void>) => {
    if(current.current) return;
    const controller=new AbortController();current.current=controller;
    setBusy(true);setNotice('');
    try {
      const apply=await work(controller.signal);
      if(!controller.signal.aborted)apply();
    } catch {
      if(!controller.signal.aborted){
        // A revoked session or binding must not leave previously fetched data on-screen.
        setStatus(null);setClip('');setAudio(null);setUsage(null);setAlignment(null);
        setNotice('No se pudo verificar Suno. Revisa la autorización de ATLAS y la configuración del proveedor.');
      }
    } finally {
      if(current.current===controller){current.current=null;setBusy(false);}
    }
  };
  return <section className="creator-status" aria-label="Biblioteca Suno">
    <strong>Suno · biblioteca personal</strong>
    <span>Consulta canciones y letras existentes; no genera, descarga ni publica audio.</span>
    <button type="button" disabled={busy} onClick={()=>void action(async signal=>{
      const value=await getCreatorSunoStatus(signal);
      return ()=>{setStatus(value);setClip(value.clip_ids[0]||'');setAudio(null);setAlignment(null);setUsage(null);};
    })}>Verificar conexión</button>
    {status?.configured===false && <p>Conector no configurado. No se enviaron solicitudes a Suno.</p>}
    {status?.configured && <>
      <p>Configuración local disponible; la conexión con Suno se confirma al consultar.</p>
      <button type="button" disabled={busy} onClick={()=>void action(async signal=>{const value=await getCreatorSunoUsage(signal);return ()=>setUsage(value);})}>Consultar consumo</button>
      {usage && <div role="status"><p>Plan: {usage.plan_id} · {usage.features.length} funciones informadas.</p>
        <ul>{usage.total_usage && <UsageWindow label="Cuota compartida" meter={usage.total_usage}/>}
        {Object.entries(usage.metered_features).map(([name,meter])=><UsageWindow key={name} label={name} meter={meter}/>)}</ul>
        {!usage.total_usage && Object.keys(usage.metered_features).length===0 && <p>El proveedor no informó contadores.</p>}
      </div>}
      {status.clip_ids.length===0 ? <p>No hay canciones autorizadas todavía.</p> : <>
        <label><span>Canción autorizada</span><select value={clip} disabled={busy} onChange={e=>{setClip(e.target.value);setAudio(null);setAlignment(null);}}>
          {status.clip_ids.map(id=><option value={id} key={id}>{id}</option>)}
        </select></label>
        <button type="button" disabled={busy||!clip} onClick={()=>void action(async signal=>{
          const value=await getCreatorSunoAudio(clip,signal);return ()=>{setAudio(value);setAlignment(null);};
        })}>Consultar canción</button>
        {audio && <div><p>{audio.title||'Sin título'} · {audio.status}</p>
          {audio.song_url && ['streaming','complete'].includes(audio.status) && <a href={audio.song_url} target="_blank" rel="noopener noreferrer">Escuchar en Suno</a>}
          {audio.status==='complete' && <button type="button" disabled={busy || alignment?.status==='complete'||alignment?.status==='unavailable'} onClick={()=>void action(async signal=>{
            const value=await requestCreatorSunoAlignment(audio.id,signal);return ()=>setAlignment(value);
          })}>{alignment?.status==='processing'?'Consultar letras de nuevo':'Ver letras (solicitar alineación)'}</button>}
        </div>}
        {alignment?.status==='processing' && <p>En preparación. Puedes consultar de nuevo manualmente.</p>}
        {alignment?.status==='unavailable' && <p>El proveedor no pudo alinear las letras.</p>}
        {alignment?.status==='complete' && <div><strong>Letras con marcas de tiempo</strong>
          {alignment.words.length===0?<p>Sin palabras alineadas.</p>:<ol>{alignment.words.map((word,i)=><li key={i}>{word.start_s.toFixed(2)} s – {word.end_s.toFixed(2)} s: {word.word}{!word.success?' (estimado)':''}</li>)}</ol>}
        </div>}
      </>}
    </>}
    {busy&&<p role="status">Consultando…</p>}
    {notice&&<p role="alert">{notice}</p>}
  </section>;
}
