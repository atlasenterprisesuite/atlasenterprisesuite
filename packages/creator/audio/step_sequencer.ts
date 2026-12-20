/** Original procedural sounds only. No asset, provider, network or storage dependency. */
export const SEQUENCE_TRACKS = ['Kick', 'Tom', 'Click', 'Bass'] as const;
export const SEQUENCE_STEPS = 16;
export type SequenceState = { pattern: readonly (readonly boolean[])[]; bpm: number; volume: number };
export function createPattern(): boolean[][] {
  const hits = [[0, 4, 8, 12], [4, 12], [2, 6, 10, 14], [0, 7, 10]];
  return hits.map(row => Array.from({length: SEQUENCE_STEPS}, (_, i) => row.includes(i)));
}
export function toggleStep(pattern: boolean[][], track: number, step: number): boolean[][] {
  if (!Number.isInteger(track) || track < 0 || track >= SEQUENCE_TRACKS.length ||
      !Number.isInteger(step) || step < 0 || step >= SEQUENCE_STEPS) throw new Error('invalid_step');
  return pattern.map((row, i) => i !== track ? row : row.map((value, j) => j === step ? !value : value));
}
export function stepDuration(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm < 40 || bpm > 240) throw new Error('invalid_tempo');
  return 15 / bpm;
}
export function createSequenceSession(context: AudioContext, read: () => SequenceState, onError: () => void) {
  const master = context.createGain();
  const voices = new Map<OscillatorNode, GainNode>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let running = false, disposed = false, step = 0, next = 0;
  function stop() {
    if (disposed) return;
    disposed = true;
    running = false;
    if (timer !== undefined) clearInterval(timer);
    for (const [source, envelope] of voices) {
      source.onended = null;
      try { source.stop(); } catch { /* Already ended. */ }
      source.disconnect();
      envelope.disconnect();
    }
    voices.clear();
    master.disconnect();
  }
  function schedule(track: number, when: number) {
    const {voice, envelope} = schedulePercussion(context, master, track, when);
    voices.set(voice, envelope);
    voice.onended = () => {
      voice.disconnect();
      envelope.disconnect();
      voices.delete(voice);
    };
  }
  function tick() {
    if (!running) return;
    if (context.state !== 'running') { stop(); onError(); return; }
    const state = read();
    const interval = stepDuration(state.bpm);
    if (!Number.isFinite(state.volume) || state.volume < 0 || state.volume > 1 ||
        state.pattern.length !== SEQUENCE_TRACKS.length ||
        !state.pattern.every(row => row.length === SEQUENCE_STEPS && row.every(v => typeof v === 'boolean')))
      throw new Error('invalid_sequence');
    master.gain.value = 0.15 * state.volume;
    const now = context.currentTime;
    // Do not fire a backlog of notes after background timer throttling.
    if (next < now) next = now + 0.02;
    while (next < now + 0.10) {
      state.pattern.forEach((row, track) => { if (row[step]) schedule(track, next); });
      step = (step + 1) % SEQUENCE_STEPS;
      next += interval;
    }
  }
  return {
    start() {
      if (running || disposed) return;
      try {
        master.connect(context.destination);
        running = true;
        next = context.currentTime + 0.02;
        tick();
        if (running) timer = setInterval(() => { try { tick(); } catch { stop(); onError(); } }, 25);
      } catch (error) { stop(); throw error; }
    },
    stop
  };
}

const PERCUSSION_DURATION = [0.17, 0.095, 0.032, 0.12];
const percussionFrequency = (track: number, bass: number) => [130,220,1700,bass][track];
const percussionGain = (track: number) => track === 2 ? 0.12 : 0.25;

/** The live Web Audio sequencer and PCM export share the original voice parameters. */
function schedulePercussion(context: BaseAudioContext, master: GainNode, track: number, when: number, bassFrequency = 82.41) {
  const voice = context.createOscillator();
  const envelope = context.createGain();
  const duration = PERCUSSION_DURATION[track];
  voice.type = track === 2 ? 'triangle' : 'sine';
  voice.frequency.setValueAtTime(percussionFrequency(track,bassFrequency), when);
  if (track < 2) voice.frequency.exponentialRampToValueAtTime(track === 0 ? 42 : 100, when + duration);
  envelope.gain.setValueAtTime(0.001, when);
  envelope.gain.exponentialRampToValueAtTime(percussionGain(track), when + 0.004);
  envelope.gain.exponentialRampToValueAtTime(0.001, when + duration);
  voice.connect(envelope);
  envelope.connect(master);
  try {
    voice.start(when);
    voice.stop(when + duration + 0.005);
  } catch (error) {
    try { voice.stop(); } catch { /* not started */ }
    voice.disconnect();
    envelope.disconnect();
    throw error;
  }
  return {voice, envelope};
}

export const INSTRUMENTAL_BARS = [4, 8, 16] as const;
const SAMPLE_RATE = 44100;
const MAX_FRAMES = SAMPLE_RATE * 100;
type InstrumentalNote =
  | { kind: 'rhythm'; track: number; at: number; frequency: number }
  | { kind: 'harmony'; at: number; frequency: number; length: number; gain: number };
const frequency = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** Bounded original procedural composition. No AI models, network or imported recordings. */
export function planInstrumental(state: SequenceState, bars: number) {
  if (!(INSTRUMENTAL_BARS as readonly number[]).includes(bars)) throw new Error('invalid_bars');
  const step = stepDuration(state.bpm);
  if (!Number.isFinite(state.volume) || state.volume < 0 || state.volume > 1 ||
      !Array.isArray(state.pattern) || state.pattern.length !== SEQUENCE_TRACKS.length ||
      !state.pattern.every(row => Array.isArray(row) && row.length === SEQUENCE_STEPS && row.every(v => typeof v === 'boolean')))
    throw new Error('invalid_sequence');
  const barLength = step * SEQUENCE_STEPS;
  const notes: InstrumentalNote[] = [];
  // E minor, C, G, D: original arpeggio rhythm and voicing, no source song.
  const chords = [[52, 55, 59, 64], [48, 55, 60, 64], [55, 59, 62, 67], [50, 57, 62, 66]];
  for (let bar = 0; bar < bars; bar++) {
    const chord = chords[bar % chords.length];
    const offset = bar * barLength;
    for (let i = 0; i < SEQUENCE_STEPS; i++) {
      state.pattern.forEach((row, track) => {
        if (row[i]) notes.push({kind:'rhythm', track, at: offset + i*step, frequency:frequency(chord[0]-12)});
      });
    }
    for (let beat = 0; beat < 8; beat++) {
      notes.push({kind:'harmony', at:offset + beat*step*2, frequency:frequency(chord[[0,2,1,3,2,1,3,2][beat]]), length:step*1.8, gain:0.16});
    }
    for (const pitch of chord.slice(0,3)) {
      notes.push({kind:'harmony', at:offset, frequency:frequency(pitch), length:barLength*0.97, gain:0.07});
    }
  }
  return {bars, duration:barLength*bars, volume:state.volume, notes};
}

/** PCM16 little-endian, mono. Reject nonfinite samples and oversized allocations. */
export function encodeMonoWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  if (sampleRate !== SAMPLE_RATE || !samples.length || samples.length > MAX_FRAMES) throw new Error('invalid_wav_size');
  const buffer = new ArrayBuffer(44 + samples.length*2);
  const view = new DataView(buffer);
  const tag = (offset: number, value: string) => {
    for (let i=0; i<value.length; i++) view.setUint8(offset+i,value.charCodeAt(i));
  };
  tag(0,'RIFF'); view.setUint32(4,buffer.byteLength-8,true); tag(8,'WAVE');
  tag(12,'fmt '); view.setUint32(16,16,true); view.setUint16(20,1,true);
  view.setUint16(22,1,true); view.setUint32(24,sampleRate,true);
  view.setUint32(28,sampleRate*2,true); view.setUint16(32,2,true); view.setUint16(34,16,true);
  tag(36,'data'); view.setUint32(40,samples.length*2,true);
  for (let i=0;i<samples.length;i++) {
    if (!Number.isFinite(samples[i])) throw new Error('invalid_audio_sample');
    const v=Math.max(-1,Math.min(1,samples[i]));
    view.setInt16(44+i*2,Math.round(v<0?v*32768:v*32767),true);
  }
  return buffer;
}

/** Render the same procedural voice parameters into bounded PCM on the device.
 * No browser audio context, network, storage or provider fallback is required. */
export async function renderInstrumental(state: SequenceState, bars: number, signal?: AbortSignal): Promise<Blob> {
  const plan = planInstrumental(state,bars);
  const frames = Math.ceil((plan.duration+0.25)*SAMPLE_RATE);
  if (frames > MAX_FRAMES) throw new Error('render_limit');
  if (signal?.aborted) throw new Error('render_cancelled');
  const samples = new Float32Array(frames);
  const master = 0.65*plan.volume;
  for (let index=0;index<plan.notes.length;index++) {
    if (signal?.aborted) throw new Error('render_cancelled');
    const note = plan.notes[index];
    const rhythm = note.kind === 'rhythm';
    const duration = rhythm ? PERCUSSION_DURATION[note.track] : note.length;
    const gain = rhythm ? percussionGain(note.track) : note.gain;
    const attack = rhythm ? 0.004 : Math.min(0.04,duration/4);
    const start = Math.round(note.at*SAMPLE_RATE);
    const length = Math.min(frames-start,Math.ceil(duration*SAMPLE_RATE));
    const initialFreq = rhythm ? percussionFrequency(note.track,note.frequency) : note.frequency;
    const finalFreq = rhythm && note.track < 2 ? (note.track===0?42:100) : initialFreq;
    const phaseStep = 2*Math.PI*initialFreq/SAMPLE_RATE;
    const decayFactor = (finalFreq/initialFreq)**(1/Math.max(1,length));
    const triangle = !rhythm || note.track===2;
    let phase = 0, delta = phaseStep;
    for(let i=0;i<length;i++) {
      const t=i/SAMPLE_RATE;
      // Linear attack and exponential decay ending at zero, no borrowed samples.
      const env=t<attack?t/attack:Math.exp(-6*(t-attack)/(duration-attack))*Math.min(1,(duration-t)/0.004);
      const sample=triangle?2*Math.asin(Math.sin(phase))/Math.PI:Math.sin(phase);
      samples[start+i]+=master*gain*env*sample;
      phase+=delta;
      delta*=decayFactor;
    }
    // Keep the main thread responsive and honour route cancellation.
    if (index%16===15) await new Promise<void>(resolve=>setTimeout(resolve,0));
  }
  if (signal?.aborted) throw new Error('render_cancelled');
  return new Blob([encodeMonoWav(samples,SAMPLE_RATE)],{type:'audio/wav'});
}
