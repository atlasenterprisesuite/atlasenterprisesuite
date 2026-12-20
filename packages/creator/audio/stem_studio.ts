/** Local stereo-position DSP, NOT semantic source separation. No model or network. */
export const STEM_RATE = 22050;
export const STEM_SECONDS = 300;
export const STEM_MAX_FRAMES = STEM_RATE * STEM_SECONDS;
export type MelodyNote = {midi:number; start:number; end:number};
const pause = () => new Promise<void>(resolve => setTimeout(resolve,0));
function checkAbort(signal?:AbortSignal) { if(signal?.aborted) throw new Error('stem_cancelled'); }
function checkLength(n:number) { if(!Number.isInteger(n)||n<1||n>STEM_MAX_FRAMES) throw new Error('invalid_stem_length'); }
function checkSample(x:number) { if(!Number.isFinite(x)||Math.abs(x)>1) throw new Error('invalid_stem_sample'); }
export async function splitStereo(left:Float32Array,right:Float32Array,signal?:AbortSignal) {
  checkAbort(signal);checkLength(left.length);
  if(left.length!==right.length) throw new Error('stereo_length_mismatch');
  const center=new Float32Array(left.length),sideL=new Float32Array(left.length),sideR=new Float32Array(left.length);
  for(let i=0;i<left.length;i++){
    if(i%65536===0){checkAbort(signal);await pause();checkAbort(signal);}
    const l=left[i],r=right[i];checkSample(l);checkSample(r);
    center[i]=(l+r)*0.5;sideL[i]=(l-r)*0.5;sideR[i]=-sideL[i];
  }
  return {center,sideL,sideR};
}
/** Monophonic pitch estimator: mean removal, decimation, normalized autocorrelation.
 * Silence and low periodicity are omitted; mixed center audio can be wrong. */
export async function extractNotes(samples:Float32Array,signal?:AbortSignal):Promise<MelodyNote[]> {
  checkAbort(signal);checkLength(samples.length);
  for(let i=0;i<samples.length;i++){if(i%131072===0){checkAbort(signal);await pause();checkAbort(signal);}checkSample(samples[i]);}
  const factor=5,rate=STEM_RATE/factor,win=300,hop=882;
  const minLag= Math.floor(rate/880),maxLag=Math.ceil(rate/80);
  const frame=new Float64Array(win),scores=new Float64Array(maxLag+2);
  const notes:MelodyNote[]=[];
  let current:MelodyNote|null=null;
  const flush=()=>{if(current && current.end-current.start>=0.10)notes.push(current);current=null;};
  for(let pos=0,frameIndex=0;pos+win*factor<=samples.length;pos+=hop,frameIndex++){
    if(frameIndex%16===0){checkAbort(signal);await pause();checkAbort(signal);}
    let mean=0;
    for(let j=0;j<win;j++){let sum=0;for(let k=0;k<factor;k++)sum+=samples[pos+j*factor+k];frame[j]=sum/factor;mean+=frame[j];}
    mean/=win;let energy=0;
    for(let j=0;j<win;j++){frame[j]-=mean;energy+=frame[j]*frame[j];}
    let midi:number|null=null;
    if(energy/win>0.000025){
      let max=0;
      for(let lag=minLag-1;lag<=maxLag+1;lag++){
        let xy=0,xx=0,yy=0;
        for(let j=0;j<win-lag;j++){const a=frame[j],b=frame[j+lag];xy+=a*b;xx+=a*a;yy+=b*b;}
        scores[lag]=xx*yy>0?xy/Math.sqrt(xx*yy):0;
        if(lag>=minLag&&lag<=maxLag)max=Math.max(max,scores[lag]);
      }
      for(let lag=minLag;lag<=maxLag;lag++){
        const b=scores[lag],a=scores[lag-1],c=scores[lag+1];
        if(b<Math.max(0.8,max*0.93)||b<a||b<c)continue;
        const denom=a-2*b+c, offset=denom?Math.max(-0.5,Math.min(0.5,0.5*(a-c)/denom)):0;
        const hz=rate/(lag+offset);
        if(hz>=80&&hz<=880)midi=Math.round(69+12*Math.log2(hz/440));
        break;
      }
    }
    const start=pos/STEM_RATE,end=Math.min(samples.length/STEM_RATE,(pos+hop)/STEM_RATE);
    if(midi===null){flush();continue;}
    if(current&&current.midi===midi)current.end=end;
    else{flush();current={midi,start,end};}
  }
  flush();checkAbort(signal);return notes;
}
export function encodeStemWav(channels:Float32Array[]):ArrayBuffer {
  if(channels.length!==1&&channels.length!==2)throw new Error('invalid_channels');
  const n=channels[0].length;checkLength(n);
  if(!channels.every(c=>c.length===n))throw new Error('invalid_channels');
  const count=channels.length, data=n*count*2, result=new ArrayBuffer(44+data),d=new DataView(result);
  const tag=(at:number,s:string)=>{for(let i=0;i<s.length;i++)d.setUint8(at+i,s.charCodeAt(i));};
  tag(0,'RIFF');d.setUint32(4,36+data,true);tag(8,'WAVE');tag(12,'fmt ');d.setUint32(16,16,true);
  d.setUint16(20,1,true);d.setUint16(22,count,true);d.setUint32(24,STEM_RATE,true);
  d.setUint32(28,STEM_RATE*count*2,true);d.setUint16(32,count*2,true);d.setUint16(34,16,true);
  tag(36,'data');d.setUint32(40,data,true);
  for(let i=0;i<n;i++)for(let c=0;c<count;c++){const v=channels[c][i];checkSample(v);d.setInt16(44+(i*count+c)*2,Math.round(v*(v<0?32768:32767)),true);}
  return result;
}
function validateNotes(notes:MelodyNote[],duration=STEM_SECONDS){
  if(notes.length>7500)throw new Error('too_many_notes');
  let end=0;
  for(const n of notes){
    if(!Number.isInteger(n.midi)||n.midi<0||n.midi>127||!Number.isFinite(n.start)||!Number.isFinite(n.end)||n.start<end||n.end<=n.start||n.end>duration)throw new Error('invalid_melody');
    end=n.end;
  }
}
/** Standard MIDI File format 0; fixed 120 BPM timebase, not detected tempo. */
export function encodeMelodyMidi(notes:MelodyNote[]):ArrayBuffer {
  validateNotes(notes);
  const track:number[]=[0,255,81,3,7,161,32,0,192,0];let prev=0;
  const delta=(v:number)=>{const bytes=[v&127];while((v>>>=7)>0)bytes.unshift((v&127)|128);track.push(...bytes);};
  for(const n of notes){
    const start=Math.max(prev,Math.round(n.start*960)),end=Math.max(start+1,Math.round(n.end*960));
    delta(start-prev);track.push(144,n.midi,80);delta(end-start);track.push(128,n.midi,0);prev=end;
  }
  track.push(0,255,47,0);
  const b=new ArrayBuffer(22+track.length),d=new DataView(b),u=new Uint8Array(b);
  u.set([77,84,104,100]);d.setUint32(4,6);d.setUint16(8,0);d.setUint16(10,1);d.setUint16(12,480);
  u.set([77,84,114,107],14);d.setUint32(18,track.length);u.set(track,22);return b;
}
export function renderGuide(notes:MelodyNote[],duration:number):Float32Array {
  const frames=Math.ceil(duration*STEM_RATE);checkLength(frames);validateNotes(notes,duration);
  const samples=new Float32Array(frames);
  for(const n of notes){
    const start=Math.round(n.start*STEM_RATE),end=Math.min(frames,Math.round(n.end*STEM_RATE)),hz=440*2**((n.midi-69)/12);
    for(let i=start;i<end;i++){const t=(i-start)/STEM_RATE,phase=2*Math.PI*hz*t;
      samples[i]=0.22*Math.min(1,t/0.012,(end-i)/STEM_RATE/0.035)*Math.exp(-2*t)*(Math.sin(phase)+0.2*Math.sin(2*phase));}
  }
  return samples;
}
