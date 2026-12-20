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
    // Bounded, synthesized percussive tones. These are not sampled recordings.
    const voice = context.createOscillator();
    const envelope = context.createGain();
    const durations = [0.17, 0.095, 0.032, 0.12];
    const frequencies = [130, 220, 1700, 82.41];
    const duration = durations[track];
    voices.set(voice, envelope);
    voice.onended = () => {
      voice.disconnect();
      envelope.disconnect();
      voices.delete(voice);
    };
    voice.type = track === 2 ? 'triangle' : 'sine';
    voice.frequency.setValueAtTime(frequencies[track], when);
    if (track < 2) voice.frequency.exponentialRampToValueAtTime(track === 0 ? 42 : 100, when + duration);
    envelope.gain.setValueAtTime(0.001, when);
    envelope.gain.exponentialRampToValueAtTime(track === 2 ? 0.12 : 0.25, when + 0.004);
    envelope.gain.exponentialRampToValueAtTime(0.001, when + duration);
    voice.connect(envelope);
    envelope.connect(master);
    voice.start(when);
    voice.stop(when + duration + 0.005);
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
