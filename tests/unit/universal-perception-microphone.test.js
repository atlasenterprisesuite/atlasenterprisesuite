import { test } from 'vitest';
import assert from 'node:assert/strict';
import { BrowserMicrophoneAdapter } from '../../apps/web/src/modules/voice/browserMicrophone';

function replace(t, key, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.onTestFinished(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
}

function fixture(t) {
  const track = { stops: 0, stop() { this.stops++; } };
  const stream = { getTracks: () => [track] };
  let requests = 0;
  let closes = 0;
  replace(t, 'navigator', { mediaDevices: { getUserMedia: async () => { requests++; return stream; } } });
  replace(t, 'AudioContext', class {
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() { return { fftSize: 0, getFloatTimeDomainData() {} }; }
    async close() { closes++; }
  });
  replace(t, 'MediaRecorder', class extends EventTarget {
    state = 'inactive';
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.dispatchEvent(new Event('stop')); }
  });
  // Never schedule real timers in these synthetic tests.
  replace(t, 'setInterval', () => 42);
  replace(t, 'clearInterval', () => {});
  return { track, stream, requests: () => requests, closes: () => closes };
}

test('failed audio context initialization releases capture and permits retry', async t => {
  const f = fixture(t);
  const GoodContext = globalThis.AudioContext;
  globalThis.AudioContext = class { constructor() { throw new Error('context_failed'); } };
  const mic = new BrowserMicrophoneAdapter();
  await assert.rejects(mic.start(), /context_failed/);
  assert.equal(f.track.stops, 1);
  globalThis.AudioContext = GoodContext;
  await mic.start();
  await mic.stop();
  assert.equal(f.track.stops, 2);
});

test('failed recorder initialization stops tracks and closes context', async t => {
  const f = fixture(t);
  let cleared = 0;
  globalThis.clearInterval = () => { cleared++; };
  globalThis.MediaRecorder = class { constructor() { throw new Error('recorder_failed'); } };
  await assert.rejects(new BrowserMicrophoneAdapter().start(), /recorder_failed/);
  assert.equal(f.track.stops, 1);
  assert.equal(f.closes(), 1);
  assert.equal(cleared, 1);
});

test('concurrent starts do not request a second stream', async t => {
  const f = fixture(t);
  const mic = new BrowserMicrophoneAdapter();
  const first = mic.start();
  const second = mic.start();
  const outcomes = await Promise.allSettled([first, second]);
  await mic.stop();
  assert.equal(outcomes[0].status, 'fulfilled');
  assert.equal(outcomes[1].status, 'rejected');
  assert.match(outcomes[1].reason.message, /recording_already_started/);
  assert.equal(f.requests(), 1);
});
