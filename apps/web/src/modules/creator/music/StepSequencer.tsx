import { useEffect, useRef, useState } from 'react';
import { createPattern, createSequenceSession, SEQUENCE_STEPS, SEQUENCE_TRACKS, toggleStep } from '../../../../../../packages/creator/audio/step_sequencer';
import './step-sequencer.css';

export function StepSequencer() {
  const [pattern, setPattern] = useState(createPattern);
  const [bpm, setBpm] = useState(100);
  const [volume, setVolume] = useState(0.5);
  const [phase, setPhase] = useState<'idle' | 'starting' | 'playing'>('idle');
  const [message, setMessage] = useState('Edit the steps, then press Play sequence.');
  const state = useRef({pattern, bpm, volume});
  state.current = {pattern, bpm, volume};
  const contextRef = useRef<AudioContext | null>(null);
  const sessionRef = useRef<ReturnType<typeof createSequenceSession> | null>(null);
  const token = useRef(0);
  function release() {
    token.current++;
    sessionRef.current?.stop();
    sessionRef.current = null;
    const context = contextRef.current;
    contextRef.current = null;
    if (context) void context.close().catch(() => {});
  }
  useEffect(() => {
    function onHidden() {
      if (document.hidden && contextRef.current) {
        release();
        setPhase('idle');
        setMessage('Sequence stopped while the page was hidden.');
      }
    }
    document.addEventListener('visibilitychange', onHidden);
    return () => { document.removeEventListener('visibilitychange', onHidden); release(); };
  }, []);
  function stop(note = 'Sequence stopped.') {
    release();
    setPhase('idle');
    setMessage(note);
  }
  async function play() {
    release();
    const generation = token.current;
    setPhase('starting');
    setMessage('Starting audio…');
    try {
      if (!window.AudioContext) throw new Error('unsupported');
      const context = new window.AudioContext();
      contextRef.current = context;
      await context.resume();
      if (generation !== token.current) return;
      if (context.state !== 'running') throw new Error('not_running');
      const session = createSequenceSession(context, () => state.current, () => {
        if (generation === token.current) stop('Audio interrupted. Press Play sequence to restart.');
      });
      sessionRef.current = session;
      session.start();
      if (generation !== token.current) return;
      setPhase('playing');
      setMessage('Playing original synthesized sounds locally.');
    } catch {
      if (generation === token.current) stop('Audio unavailable. Check browser audio settings.');
    }
  }
  return <section className="atlas-dj-panel atlas-sequence" aria-labelledby="atlas-sequence-title">
    <header><h2 id="atlas-sequence-title">Remix Studio · Step sequencer</h2><p>Compose a 16-step rhythm with four original synthesized sounds. Pattern edits stay in this session.</p></header>
    <div className="atlas-dj-buttons">
      <button type="button" disabled={phase !== 'idle'} onClick={() => void play()}>Play sequence</button>
      <button type="button" disabled={phase === 'idle'} onClick={() => stop()}>Stop sequence</button>
      <button type="button" onClick={() => setPattern(createPattern())}>Reset pattern</button>
      <button type="button" onClick={() => setPattern(Array.from({length: SEQUENCE_TRACKS.length}, () => Array(SEQUENCE_STEPS).fill(false)))}>Clear pattern</button>
    </div>
    <div className="atlas-sequence-controls">
      <label>Tempo · {bpm} BPM<input type="range" min="40" max="240" value={bpm} onChange={e => setBpm(Number(e.target.value))}/></label>
      <label>Volume · {Math.round(volume * 100)}%<input type="range" min="0" max="1" step="0.05" value={volume} onChange={e => setVolume(Number(e.target.value))}/></label>
    </div>
    {SEQUENCE_TRACKS.map((name, track) => <fieldset key={name} className="atlas-sequence-lane">
      <legend>{name}</legend>
      <div className="atlas-sequence-steps">{pattern[track].map((active, step) => <button
        key={step} type="button" aria-pressed={active} aria-label={name + ' step ' + (step + 1)}
        onClick={() => setPattern(prev => toggleStep(prev, track, step))}>{step + 1}</button>)}</div>
    </fieldset>)}
    <p className="atlas-dj-status" role="status">{message}</p>
    <p className="atlas-dj-disclaimer">No audio upload, provider credits, sample extraction or export. Use low listening volume. The local DJ mixer remains available for your authorized files.</p>
  </section>;
}
