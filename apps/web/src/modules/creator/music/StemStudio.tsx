import { useEffect, useRef, useState } from 'react';
import { STEM_RATE, STEM_SECONDS, STEM_MAX_FRAMES, splitStereo, extractNotes, encodeStemWav, encodeMelodyMidi, renderGuide } from '../../../../../../packages/creator/audio/stem_studio';

type Output = {label:string;name:string;url:string;audio:boolean};
const MAX_FILE_BYTES=30*1024*1024;
export function StemStudio(){
  const [file,setFile]=useState<File|null>(null);
  const [authorized,setAuthorized]=useState(false);
  const [mode,setMode]=useState<'stereo'|'melody'>('stereo');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('Choose authorized audio or try the synthetic demo.');
  const [outputs,setOutputs]=useState<Output[]>([]);
  const job=useRef({generation:0, controller:null as AbortController|null, urls:[] as string[]});
  const panel=useRef<HTMLElement|null>(null);
  const release=()=>{
    job.current.generation++;
    job.current.controller?.abort();
    job.current.controller=null;
    panel.current?.querySelectorAll('audio').forEach(a=>a.pause());
    job.current.urls.forEach(url=>URL.revokeObjectURL(url));
    job.current.urls=[];
  };
  useEffect(()=>{
    const hidden=()=>{if(document.hidden)panel.current?.querySelectorAll('audio').forEach(a=>a.pause());};
    document.addEventListener('visibilitychange',hidden);
    return ()=>{document.removeEventListener('visibilitychange',hidden);release();};
  },[]);
  const clear=()=>{release();setOutputs([]);setBusy(false);setMessage('No outputs retained.');};
  async function run(demo:boolean){
    if(job.current.controller||(!demo&&(!file||!authorized)))return;
    release();setOutputs([]);setBusy(true);setMessage('Processing locally…');
    const controller=new AbortController(), generation=job.current.generation;
    job.current.controller=controller;
    const current=()=>generation===job.current.generation&&!controller.signal.aborted;
    const staged:Output[]=[];
    try{
      let channels:Float32Array[];
      if(demo){
        const n=STEM_RATE*4,left=new Float32Array(n),right=new Float32Array(n);
        const notes=[220,261.63,329.63,293.66];
        for(let i=0;i<n;i++){
          const t=i/STEM_RATE,beat=Math.floor(t),local=t-beat,env=Math.min(1,local/0.02,(1-local)/0.06);
          const center=0.3*env*Math.sin(2*Math.PI*notes[beat]*local);
          const side=0.15*Math.sin(2*Math.PI*110*t);
          left[i]=center+side;right[i]=center-side;
        }
        channels=[left,right];
      }else{
        if(!file||file.size===0||file.size>MAX_FILE_BYTES)throw new Error('File must be between 1 byte and 30 MB.');
        const data=await file.arrayBuffer();if(!current())return;
        if(typeof OfflineAudioContext==='undefined')throw new Error('Local audio decoding unavailable.');
        const context=new OfflineAudioContext(2,1,STEM_RATE);
        const decoded=await context.decodeAudioData(data);if(!current())return;
        if(decoded.length>STEM_MAX_FRAMES||decoded.sampleRate!==STEM_RATE||decoded.numberOfChannels<1||decoded.numberOfChannels>2)
          throw new Error('Use mono or stereo audio, up to 5 minutes.');
        channels=Array.from({length:decoded.numberOfChannels},(_,i)=>decoded.getChannelData(i));
      }
      const add=(label:string,name:string,bytes:ArrayBuffer,audio:boolean)=>{
        if(!current())return;
        const url=URL.createObjectURL(new Blob([bytes],{type:audio?'audio/wav':'audio/midi'}));
        job.current.urls.push(url);staged.push({label,name,url,audio});
      };
      let melody:Float32Array;
      if(demo||mode==='stereo'){
        if(channels.length!==2)throw new Error('Stereo required. For an isolated mono vocal choose Melody guide.');
        const p=await splitStereo(channels[0],channels[1],controller.signal);if(!current())return;
        melody=p.center;
        add('Center estimate (not isolated vocals)','atlas-center.wav',encodeStemWav([p.center]),true);
        add('Side residual (not guaranteed instrumental)','atlas-side.wav',encodeStemWav([p.sideL,p.sideR]),true);
      }else{
        if(channels.length!==1)throw new Error('Supply an already isolated mono voice or instrument for melody mode.');
        melody=channels[0];
      }
      const notes=await extractNotes(melody,controller.signal);if(!current())return;
      if(notes.length){
        add('Estimated melody guide','atlas-melody-guide.wav',encodeStemWav([renderGuide(notes,melody.length/STEM_RATE)]),true);
        add('Estimated MIDI notes','atlas-melody.mid',encodeMelodyMidi(notes),false);
      }
      if(!staged.length)throw new Error('No reliable periodic melody detected.');
      setOutputs(staged);setMessage(notes.length? `Local processing finished: ${notes.length} estimated notes. Listen before using.`:'Stereo components ready; no periodic melody detected.');
    }catch(error){
      if(!current())return;
      job.current.urls.forEach(url=>URL.revokeObjectURL(url));job.current.urls=[];
      setOutputs([]);setMessage(error instanceof Error?error.message:'Local processing failed.');
    }finally{
      if(current()){job.current.controller=null;setBusy(false);}
    }
  }
  return <section ref={panel} className="atlas-dj-panel" aria-labelledby="stem-studio-title">
    <h2 id="stem-studio-title">Stem Studio · Stereo &amp; melody lab</h2>
    <p>Experimental local center/side decomposition, not AI vocal separation. Centered instruments remain in the center; side tracks may contain vocals. Coros and lead cannot be identified individually. For better melody estimates, use an already isolated mono vocal.</p>
    <label>Operation <select value={mode} disabled={busy} onChange={e=>{clear();setMode(e.target.value==='melody'?'melody':'stereo');}}>
      <option value="stereo">Stereo center and side estimates</option><option value="melody">Melody guide from isolated mono audio</option>
    </select></label>
    <label className="atlas-dj-upload">Authorized audio (maximum 30 MB / {STEM_SECONDS/60} minutes)
      <input type="file" accept="audio/*,.mp3,.m4a,.wav,.ogg,.flac" disabled={busy} onChange={e=>{clear();setFile(e.target.files?.[0]??null);setAuthorized(false);}}/>
    </label>
    <label><input type="checkbox" checked={authorized} disabled={busy} onChange={e=>setAuthorized(e.target.checked)}/> I have permission to process this audio locally.</label>
    <div className="atlas-dj-buttons">
      <button type="button" disabled={busy||!file||!authorized} onClick={()=>void run(false)}>Process local audio</button>
      <button type="button" disabled={busy} onClick={()=>void run(true)}>Run synthetic demo</button>
      <button type="button" disabled={!busy&&!outputs.length} onClick={clear}>{busy?'Cancel':'Clear results'}</button>
    </div>
    <p role="status">{message}</p>
    {outputs.map(out=><div key={out.name} className="atlas-dj-track">
      <strong>{out.label}</strong>
      {out.audio&&<audio controls preload="none" aria-label={out.label} style={{width:'100%',maxWidth:'100%'}} src={out.url} onPlay={event=>{panel.current?.querySelectorAll('audio').forEach(a=>{if(a!==event.currentTarget)a.pause();});}}/>}
      <a href={out.url} download={out.name}>Download {out.name}</a>
    </div>)}
    <p>Outputs are temporary. WAV: PCM16 at 22.05 kHz; MIDI: estimated monophonic notes, fixed timebase, not song tempo. No upload, no credits, no automatic playback.</p>
  </section>;
}
