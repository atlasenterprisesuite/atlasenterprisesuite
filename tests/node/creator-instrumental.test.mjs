import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPattern, planInstrumental, encodeMonoWav, renderInstrumental } from '../../packages/creator/audio/step_sequencer.ts';
const state = () => ({pattern:createPattern(), bpm:100, volume:0.5});
test('composition uses current rhythm and original harmonic arrangement', () => {
  const plan=planInstrumental(state(),8);
  assert.equal(plan.bars,8);
  assert.equal(plan.duration,19.2);
  assert.ok(plan.notes.some(n=>n.kind==='rhythm'));
  assert.ok(plan.notes.some(n=>n.kind==='harmony'));
});
test('deterministic composition',()=>assert.deepEqual(planInstrumental(state(),4),planInstrumental(state(),4)));
test('variable tempo changes duration',()=>assert.equal(planInstrumental({...state(),bpm:120},4).duration,8));
test('invalid bar counts rejected',()=>{for(const n of [0,1,5,32,Infinity,NaN]) assert.throws(()=>planInstrumental(state(),n));});
test('invalid tempo rejected',()=>{for(const bpm of [0,NaN,Infinity,241]) assert.throws(()=>planInstrumental({...state(),bpm},4));});
test('invalid volume rejected',()=>{for(const volume of [-1,2,NaN]) assert.throws(()=>planInstrumental({...state(),volume},4));});
test('malformed pattern rejected',()=>assert.throws(()=>planInstrumental({...state(),pattern:[[true]]},4)));
test('input pattern unchanged',()=>{const s=state(), before=structuredClone(s);planInstrumental(s,4);assert.deepEqual(s,before);});
test('clear pattern produces harmony without rhythm',()=>assert.ok(planInstrumental({...state(),pattern:Array.from({length:4},()=>Array(16).fill(false))},4).notes.every(n=>n.kind==='harmony')));
test('all notes fit inside arrangement',()=>{const p=planInstrumental({...state(),bpm:240},16);assert.ok(p.notes.every(n=>n.at>=0&&n.at<p.duration));});
test('WAV headers and signed samples are correct',()=>{const b=encodeMonoWav(new Float32Array([-1,0,1]),44100);const d=new DataView(b);assert.equal(new TextDecoder().decode(b.slice(0,4)),'RIFF');assert.equal(d.getUint32(4,true),42);assert.equal(d.getUint32(24,true),44100);assert.equal(d.getUint16(22,true),1);assert.equal(d.getUint32(40,true),6);assert.equal(d.getInt16(44,true),-32768);assert.equal(d.getInt16(48,true),32767);});
test('WAV clips finite samples and rejects invalid input',()=>{const d=new DataView(encodeMonoWav(new Float32Array([-2,2]),44100));assert.equal(d.getInt16(44,true),-32768);assert.equal(d.getInt16(46,true),32767);assert.throws(()=>encodeMonoWav(new Float32Array([NaN]),44100));assert.throws(()=>encodeMonoWav(new Float32Array(0),44100));});
test('real local PCM render produces non-silent bounded WAV without Web Audio or provider',async()=>{
  const blob=await renderInstrumental({...state(),bpm:240},4);
  assert.equal(blob.type,'audio/wav');
  const bytes=await blob.arrayBuffer(), view=new DataView(bytes);
  assert.equal(view.getUint32(40,true),Math.ceil(4.25*44100)*2);
  let peak=0;
  for(let i=44;i<bytes.byteLength;i+=2)peak=Math.max(peak,Math.abs(view.getInt16(i,true)));
  assert.ok(peak>100&&peak<32767);
});
test('cancelled export does not produce an artifact',async()=>{
  const c=new AbortController();c.abort();
  await assert.rejects(()=>renderInstrumental(state(),4,c.signal),/render_cancelled/);
});
