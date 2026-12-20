import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPattern, toggleStep, stepDuration, createSequenceSession } from '../../packages/creator/audio/step_sequencer.ts';

test('four independent 16-step tracks, immutable pattern editing and strict indices', () => {
  const p = createPattern();
  assert.equal(p.length, 4);
  assert.ok(p.every(row => row.length === 16 && row.every(v => typeof v === 'boolean')));
  const next = toggleStep(p, 0, 0);
  assert.equal(next[0][0], !p[0][0]);
  assert.equal(next[1], p[1]);
  assert.throws(() => toggleStep(p, 4, 0));
  assert.throws(() => toggleStep(p, 0, -1));
});
test('tempo uses sixteenth notes and rejects invalid values', () => {
  assert.equal(stepDuration(120), 0.125);
  assert.equal(stepDuration(60), 0.25);
  for (const bpm of [NaN, Infinity, 0, 241, 39]) assert.throws(() => stepDuration(bpm));
});
function mockContext() {
  const sources = [], gains = [];
  const parameter = () => ({value: 0, setValueAtTime(){}, exponentialRampToValueAtTime(){}});
  const context = { currentTime: 0, destination: {}, state: 'running',
    createGain(){const n={gain:parameter(),connect(){},disconnect(){this.disconnected=true}}; gains.push(n); return n;},
    createOscillator(){const n={frequency:parameter(),connect(){},disconnect(){this.disconnected=true},start(t){this.startTime=t},stop(t){this.stopTime=t}}; sources.push(n); return n;}
  };
  return {context,sources,gains};
}
test('no autoplay; scheduled voices use audio clock, bounded master and stop disconnects all', () => {
  const {context,sources,gains}=mockContext();
  const p=Array.from({length:4},()=>Array(16).fill(true));
  const session=createSequenceSession(context,()=>({pattern:p,bpm:120,volume:1}),()=>{});
  assert.equal(sources.length,0);
  session.start();
  assert.equal(sources.length,4);
  assert.ok(sources.every(x=>x.startTime >= context.currentTime));
  assert.ok(gains[0].gain.value<=0.15);
  session.stop();session.stop();
  assert.ok(sources.every(x=>x.disconnected));
  assert.ok(gains.every(x=>x.disconnected));
});
test('empty pattern produces no voices; stop before start is safe and final', () => {
  const {context,sources}=mockContext();
  const s=createSequenceSession(context,()=>({pattern:Array.from({length:4},()=>Array(16).fill(false)),bpm:120,volume:0.4}),()=>{});
  s.start(); assert.equal(sources.length,0); s.stop(); s.start(); assert.equal(sources.length,0);
});
test('invalid state fails closed rather than leaving active audio', () => {
  const {context,gains}=mockContext();
  const s=createSequenceSession(context,()=>({pattern:createPattern(),bpm:NaN,volume:1}),()=>{});
  assert.throws(()=>s.start());
  assert.ok(gains.every(x=>x.disconnected));
});
