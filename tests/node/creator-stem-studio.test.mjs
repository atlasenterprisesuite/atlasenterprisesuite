import {test} from 'node:test';
import assert from 'node:assert/strict';
import {splitStereo, extractNotes, encodeStemWav, encodeMelodyMidi, renderGuide, STEM_RATE} from '../../packages/creator/audio/stem_studio.ts';
const rate=STEM_RATE;
const sine=(hz,n=rate)=>Float32Array.from({length:n},(_,i)=>0.3*Math.sin(2*Math.PI*hz*i/rate));
test('center/side decomposition reconstructs both channels and recovers synthetic sources', async()=>{
 const voice=sine(220), side=sine(330);
 const l=voice.map((x,i)=>x+side[i]), r=voice.map((x,i)=>x-side[i]);
 const p=await splitStereo(l,r);
 let err=0;
 for(let i=0;i<l.length;i++) err=Math.max(err,Math.abs(p.center[i]-voice[i]),Math.abs(p.sideL[i]-side[i]),Math.abs(p.center[i]+p.sideL[i]-l[i]),Math.abs(p.center[i]+p.sideR[i]-r[i]));
 assert.ok(err<1e-6);
});
test('mono-like material remains in center; does not claim vocal identification',async()=>{
 const x=sine(220);const p=await splitStereo(x,x);assert.ok(p.sideL.every(v=>v===0));assert.deepEqual(p.center,x);
});
test('invalid input and abort are rejected',async()=>{
 await assert.rejects(splitStereo(new Float32Array(0),new Float32Array(0)));
 await assert.rejects(splitStereo(new Float32Array([NaN]),new Float32Array(1)));
 await assert.rejects(splitStereo(new Float32Array([2]),new Float32Array(1)));
 await assert.rejects(splitStereo(new Float32Array(2),new Float32Array(1)));
 const c=new AbortController();c.abort();await assert.rejects(splitStereo(sine(220),sine(330),c.signal),/cancelled/);
});
test('known monophonic notes are recovered in order and silence has no notes',async()=>{
 const audio=new Float32Array(rate*2);audio.set(sine(220,rate/2),0);audio.set(sine(329.63,rate/2),rate);
 const notes=await extractNotes(audio);
 assert.deepEqual(notes.map(n=>n.midi),[57,64]);
 assert.ok(notes[0].start<0.1&&notes[0].end<0.6&&notes[1].start>0.9);
 assert.deepEqual(await extractNotes(new Float32Array(rate)),[]);
 await assert.rejects(extractNotes(new Float32Array([NaN])));
});
test('WAV PCM16 stereo header, interleaving, clipping policy',()=>{
 const b=encodeStemWav([new Float32Array([0.25,-0.25]),new Float32Array([-0.5,0.5])]);
 const d=new DataView(b);assert.equal(new TextDecoder().decode(b.slice(0,4)),'RIFF');
 assert.equal(d.getUint16(22,true),2);assert.equal(d.getUint32(24,true),rate);assert.equal(d.getUint32(40,true),8);
 assert.equal(d.getInt16(44,true),8192);assert.equal(d.getInt16(46,true),-16384);
 assert.throws(()=>encodeStemWav([new Float32Array([NaN])]));
});
test('MIDI type 0 has track and note on/off events; guide renders audio',()=>{
 const notes=[{midi:57,start:0.1,end:0.5},{midi:64,start:0.8,end:1.1}];
 const b=encodeMelodyMidi(notes);const d=new DataView(b);assert.equal(new TextDecoder().decode(b.slice(0,4)),'MThd');assert.equal(d.getUint16(8),0);assert.equal(d.getUint16(10),1);
 assert.equal(new TextDecoder().decode(b.slice(14,18)),'MTrk');assert.equal(d.getUint32(18),b.byteLength-22);
 const data=new Uint8Array(b);assert.ok(data.includes(0x90)&&data.includes(0x80));assert.deepEqual(Array.from(data.slice(-3)),[255,47,0]);
 const guide=renderGuide(notes,2);assert.equal(guide.length,rate*2);assert.ok(guide.some(x=>Math.abs(x)>0.05));assert.ok(guide.slice(0,rate/10).every(v=>v===0));
 assert.throws(()=>encodeMelodyMidi([{midi:130,start:0,end:1}]));
 assert.throws(()=>renderGuide(notes,0.2));
});
test('four-note synthetic mix produces expected center melody and bounded reconstruction error',async()=>{
 const n=rate*4,left=new Float32Array(n),right=new Float32Array(n),truth=new Float32Array(n);
 for(let i=0;i<n;i++){const t=i/rate,k=Math.floor(t),local=t-k,env=Math.min(1,local/.02,(1-local)/.06);truth[i]=.3*env*Math.sin(2*Math.PI*[220,261.63,329.63,293.66][k]*local);const side=.15*Math.sin(2*Math.PI*110*t);left[i]=truth[i]+side;right[i]=truth[i]-side;}
 const split=await splitStereo(left,right);let err=0;for(let i=0;i<n;i++)err=Math.max(err,Math.abs(split.center[i]-truth[i]));
 assert.ok(err<1e-6);const notes=await extractNotes(split.center);assert.deepEqual(notes.map(x=>x.midi),[57,60,64,62]);assert.ok(encodeMelodyMidi(notes).byteLength>40);
});
test('cancellation during yielding processing is fail closed',async()=>{
 const c=new AbortController();const promise=splitStereo(sine(220),sine(220),c.signal);c.abort();await assert.rejects(promise,/stem_cancelled/);
});
