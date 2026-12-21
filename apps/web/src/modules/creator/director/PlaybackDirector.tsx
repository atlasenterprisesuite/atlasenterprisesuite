/** @jsxRuntime automatic */
import { useEffect, useRef, useState } from 'react';

function format() {
  if (typeof MediaRecorder === 'undefined' || typeof HTMLCanvasElement === 'undefined' ||
      !HTMLCanvasElement.prototype.captureStream) return '';
  return ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp8,opus']
    .find(type => MediaRecorder.isTypeSupported(type)) || '';
}

export function PlaybackDirector({ sessionEvent }: { sessionEvent?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const running = useRef<AbortController | null>(null);
  const [clip, setClip] = useState<File>();
  const [music, setMusic] = useState<File>();
  const [ready, setReady] = useState(false);
  const [delay, setDelay] = useState(0);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<File>();
  const [url, setUrl] = useState('');
  const [revision, reset] = useState(0);
  const mime = format();

  useEffect(() => {
    if (!clip) return;
    const v = video.current!;
    const src = URL.createObjectURL(clip);
    v.src = src;
    return () => { v.pause(); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(src); };
  }, [clip]);
  useEffect(() => {
    if (!result) { setUrl(''); return; }
    const href = URL.createObjectURL(result);
    setUrl(href);
    return () => URL.revokeObjectURL(href);
  }, [result]);

  function clear() {
    running.current?.abort();
    setClip(undefined); setMusic(undefined); setReady(false); setResult(undefined);
    setDelay(0); reset(x => x + 1); setMessage('');
  }
  useEffect(() => {
    const hide = () => { if (document.hidden) running.current?.abort(); };
    document.addEventListener('visibilitychange', hide);
    if (sessionEvent) window.addEventListener(sessionEvent, clear);
    return () => {
      running.current?.abort();
      document.removeEventListener('visibilitychange', hide);
      if (sessionEvent) window.removeEventListener(sessionEvent, clear);
    };
  }, [sessionEvent]);

  async function run(save: boolean) {
    const v = video.current;
    if (!v || !ready || !music || running.current || (save && !mime)) return;
    if (!(v.duration > 0 && v.duration <= 180) || music.size > 64000000) {
      setMessage('Usa un video de hasta 3 minutos y audio de hasta 64 MB.'); return;
    }
    const job = new AbortController();
    running.current = job;
    const { signal } = job;
    setBusy(true); setResult(undefined); setMessage('Preparando audio…');
    let context: AudioContext | undefined;
    let recording: MediaRecorder | undefined;
    let stream: MediaStream | undefined;
    let frame = 0;
    const timer = window.setTimeout(() => job.abort(), (v.duration + 20) * 1000);
    signal.onabort = () => {
      clearTimeout(timer); cancelAnimationFrame(frame);
      v.pause(); v.currentTime = 0;
      if (recording && recording.state !== 'inactive') recording.stop();
      stream?.getTracks().forEach(track => track.stop());
      void context?.close();
      running.current = null; setBusy(false); setMessage('Cancelado.');
    };
    function finish(text: string) {
      if (signal.aborted) return;
      job.abort(); setMessage(text);
    }
    const fail = () => finish('No se pudo procesar el montaje. Prueba con MP4 y audio WAV o M4A.');
    try {
      const ctx = context = new AudioContext();
      await ctx.resume();
      if (signal.aborted) return;
      const bytes = await music.arrayBuffer();
      if (signal.aborted) return;
      const audio = await ctx.decodeAudioData(bytes);
      if (signal.aborted) return;
      const offset = delay / 1000;
      if (offset >= v.duration || -offset >= audio.duration) return finish('El desfase deja la pista fuera del video.');
      const source = ctx.createBufferSource();
      source.buffer = audio;
      source.connect(ctx.destination);
      v.currentTime = 0;
      if (save) {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight));
        canvas.width = Math.round(v.videoWidth * scale / 2) * 2;
        canvas.height = Math.round(v.videoHeight * scale / 2) * 2;
        const pen = canvas.getContext('2d')!;
        const draw = () => {
          if (signal.aborted) return;
          try { pen.drawImage(v, 0, 0, canvas.width, canvas.height); }
          catch { fail(); return; }
          frame = requestAnimationFrame(draw);
        };
        stream = canvas.captureStream(30);
        const output = ctx.createMediaStreamDestination();
        source.connect(output);
        stream.addTrack(output.stream.getAudioTracks()[0]);
        const recorder = recording = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 3000000 });
        const parts: Blob[] = [];
        recorder.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
        recorder.onerror = fail;
        recorder.onstop = () => {
          if (signal.aborted) return;
          if (!parts.length || !v.ended) return fail();
          const type = mime.split(';')[0];
          setResult(new File(parts, 'ATLAS.' + type.split('/')[1], { type }));
          finish('Archivo generado. Revisa la sincronización antes de compartir.');
        };
        await v.play();
        if (signal.aborted) return;
        recorder.start(); draw();
      } else await v.play();
      if (signal.aborted) return;
      const position = v.currentTime - offset;
      source.start(ctx.currentTime + Math.max(0, -position), Math.max(0, position));
      setMessage(save ? 'Exportando en tiempo real. Mantén la pantalla activa.' : 'Reproduciendo…');
      v.addEventListener('error', fail, { signal });
      v.addEventListener('waiting', () => finish('Reproducción interrumpida. Vuelve a intentarlo.'), {signal});
      v.addEventListener('ended', () => {
        if (recording?.state === 'recording') recording.stop();
        else finish('Vista previa terminada.');
      }, { signal });
    } catch { fail(); }
  }

  return <details className="director-panel" lang="es">
    <summary style={{cursor:'pointer',paddingBlock:12}}>Montaje local · Video y playback</summary>
    <div style={{display:'grid', gap:12, gridTemplateColumns:'minmax(0,1fr)'}}>
      <p>La mezcla reemplaza el sonido original. Hasta 3 minutos, lado mayor de 1280 px. Los archivos se procesan en este dispositivo.</p>
      <label>Video <input key={'v'+revision} style={{maxWidth:'100%'}} type="file" accept="video/*" disabled={busy}
        onChange={e => { const f=e.target.files?.[0]; if(f!==clip) setReady(false); setClip(f); setResult(undefined); setMessage(''); }} /></label>
      <label>Mezcla de audio <input key={'a'+revision} style={{maxWidth:'100%'}} type="file" accept="audio/*" disabled={busy}
        onChange={e => { setMusic(e.target.files?.[0]); setResult(undefined); setMessage(''); }} /></label>
      <video ref={video} muted playsInline preload="auto" hidden={!clip} style={{width:'100%',maxHeight:'42vh'}}
        onLoadedData={() => setReady(true)} onError={() => {setReady(false); setMessage('Video incompatible.');}} />
      <label>Desfase del audio ({delay} ms, positivo retrasa)
        <input style={{width:'100%'}} type="range" min="-3000" max="3000" step="20" value={delay} disabled={busy}
          onChange={e => {setDelay(Number(e.target.value)); setResult(undefined); setMessage('');}} /></label>
      <button className="director-action" type="button" disabled={!ready || !music || busy} onClick={() => void run(false)}>Previsualizar</button>
      <button className="director-action" type="button" disabled={!ready || !music || busy || !mime} onClick={() => void run(true)}>Exportar</button>
      <small>{mime ? 'Formato disponible: '+mime.split(';')[0] : 'Este navegador no admite la exportación local.'}</small>
      {busy && <button type="button" onClick={() => running.current?.abort()}>Cancelar</button>}
      <button type="button" onClick={clear}>Limpiar</button>
      <output aria-live="polite">{message}</output>
      {result && url && <a href={url} download={result.name}>Guardar {result.name}</a>}
      {result && navigator.canShare?.({files:[result]}) && <button type="button" onClick={() =>
        void navigator.share({files:[result]}).catch(() => setMessage('No se compartió el archivo.'))}>Compartir</button>}
    </div>
  </details>;
}
