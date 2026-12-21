/** @jsxRuntime automatic */
// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { PlaybackDirector } from '../../apps/web/src/modules/creator/director/PlaybackDirector';

it('orchestrates local playback, cancellation, delivery and session cleanup with simulated codecs', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const el = document.createElement('div');
  const root = createRoot(el);
  const revoke = vi.fn(), stop = vi.fn(), start = vi.fn();
  vi.stubGlobal('URL', {createObjectURL: () => 'blob:local', revokeObjectURL: revoke});
  vi.stubGlobal('AudioContext', class {
    currentTime = 0;
    resume() {}
    close() {}
    decodeAudioData() { return { duration: 6 }; }
    createBufferSource() { return { connect() {}, start }; }
    createMediaStreamDestination() { return {stream:{getAudioTracks: () => [{stop}]}}; }
  });
  vi.stubGlobal('MediaRecorder', class {
    static isTypeSupported() { return true; }
    state = 'inactive';
    ondataavailable?: (e:{data: Blob})=>void;
    onstop?: ()=>void;
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({data: new Blob(['fixture'])});
      this.onstop?.();
    }
  });
  const canvas = HTMLCanvasElement.prototype;
  const original = Object.getOwnPropertyDescriptor(canvas,'captureStream');
  Object.defineProperty(canvas,'captureStream',{configurable:true,value:()=>({addTrack(){},getTracks:()=>[{stop}]})});
  vi.spyOn(canvas,'getContext').mockReturnValue({drawImage(){}} as unknown as CanvasRenderingContext2D);
  const button = (s:string) => Array.from(el.querySelectorAll('button')).find(b=>b.textContent===s)!;
  try {
    act(()=>root.render(<PlaybackDirector sessionEvent="session"/>));
    const v=el.querySelector('video')!;
    Object.assign(v, {play:async()=>{}, pause(){}, load(){}});
    Object.defineProperty(v,'duration',{configurable:true,value:3});
    expect(button('Exportar').disabled).toBe(true);
    act(()=>el.querySelectorAll('input[type=file]').forEach(i=>{
      Object.defineProperty(i,'files',{value:[{size:12,arrayBuffer:async()=>new ArrayBuffer(12)}]});
      i.dispatchEvent(new Event('change',{bubbles:true}));
    }));
    act(()=>{v.dispatchEvent(new Event('loadeddata'));});
    await act(async()=>button('Previsualizar').click());
    expect(start).toHaveBeenCalledOnce();
    act(()=>button('Cancelar').click());
    expect(el.querySelector('a')).toBeNull();
    await act(async()=>button('Exportar').click());
    Object.defineProperty(v,'ended',{value:true});
    act(()=>{v.dispatchEvent(new Event('ended'));});
    expect(el.querySelector('a')?.download).toBe('ATLAS.mp4');
    expect(stop).toHaveBeenCalled();
    act(()=>{window.dispatchEvent(new Event('session'));});
    expect(button('Exportar').disabled).toBe(true);
    expect(el.querySelector('a')).toBeNull();
    expect(revoke).toHaveBeenCalledTimes(2);
  } finally {
    act(()=>root.unmount());
    if(original) Object.defineProperty(canvas,'captureStream',original);
    else Reflect.deleteProperty(canvas,'captureStream');
    vi.restoreAllMocks(); vi.unstubAllGlobals();
  }
});
