import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNavigationLocationSource } from '../../apps/web/src/modules/gps/navigationLocation';

const valid = {event:'location',latitude:0,longitude:0,horizontal_accuracy_m:null,course_deg:null,speed_mps:null,timestamp_ms:1000};
const position = {coords:{latitude:0,longitude:0,accuracy:2,heading:null,speed:null},timestamp:1000};
function native(fails=false) {
  const messages: string[] = [];
  const samples = vi.fn(), errors = vi.fn();
  const host: {webkit: unknown; __atlasNavigationReceive?: (payload: unknown) => void} = {
    webkit:{messageHandlers:{atlasNavigation:{postMessage(m:{operation:string}) {
      messages.push(m.operation);
      if (fails && m.operation==='start') throw Error('bridge down');
    }}}}
  };
  vi.stubGlobal('window',host);
  const source = createNavigationLocationSource();
  return {messages,samples,errors,host,start:()=>source.start(samples,errors)};
}
function browser() {
  let success: (p: unknown)=>void = ()=>{};
  let failure: (e: unknown)=>void = ()=>{};
  const clearWatch=vi.fn(), samples=vi.fn(), errors=vi.fn();
  vi.stubGlobal('window',{});
  vi.stubGlobal('navigator',{geolocation:{watchPosition(s: typeof success,e: typeof failure){success=s;failure=e;return 7;},clearWatch}});
  return {clearWatch,samples,errors,start:()=>createNavigationLocationSource().start(samples,errors),emit:(p:unknown)=>success(p),fail:(e:unknown)=>failure(e)};
}
afterEach(()=>vi.unstubAllGlobals());
describe('RUN 023 — isolated navigation lifecycle',()=>{
  it('preserves unknown native metrics and explicit zero',()=>{
    const n=native();const stop=n.start();n.host.__atlasNavigationReceive!(valid);
    expect(n.samples).toHaveBeenCalledWith({lat:0,lon:0,accuracy_m:null,heading_deg:null,speed_mps:null,timestamp:1000});stop();
  });
  it('rejects invalid native coordinates',()=>{
    const n=native();const stop=n.start();
    for(const patch of [{latitude:null},{longitude:'0'},{latitude:91},{longitude:-181}]) n.host.__atlasNavigationReceive!({...valid,...patch});
    expect(n.samples).not.toHaveBeenCalled();stop();
  });
  it('rejects invalid timestamps without inventing freshness',()=>{
    const n=native();const stop=n.start();
    for(const patch of [{timestamp_ms:null},{timestamp_ms:undefined},{timestamp_ms:0},{timestamp_ms:NaN}]) n.host.__atlasNavigationReceive!({...valid,...patch});
    expect(n.samples).not.toHaveBeenCalled();stop();
  });
  it('stops native sessions once and ignores saved callbacks',()=>{
    const n=native();const stop=n.start(),cb=n.host.__atlasNavigationReceive!;stop();stop();cb(valid);
    expect(n.messages).toEqual(['start','stop']);expect(n.samples).not.toHaveBeenCalled();
  });
  it('cannot revoke a replacement session with an older stop',()=>{
    const n=native();const old=n.start(),cb=n.host.__atlasNavigationReceive!;const newer=n.start();old();cb(valid);
    expect(n.samples).not.toHaveBeenCalled();n.host.__atlasNavigationReceive!(valid);expect(n.samples).toHaveBeenCalledTimes(1);newer();
  });
  it('recovers from bridge startup failure',()=>{
    const n=native(true);const stop=n.start();expect(n.host.__atlasNavigationReceive).toBeUndefined();expect(n.errors).toHaveBeenCalledWith('native_location_unavailable');stop();
  });
  it('ignores browser callbacks after stop and clears once',()=>{
    const b=browser();const stop=b.start();b.emit(position);stop();stop();b.emit(position);b.fail({code:1});
    expect(b.clearWatch).toHaveBeenCalledTimes(1);expect(b.clearWatch).toHaveBeenCalledWith(7);expect(b.samples).toHaveBeenCalledTimes(1);expect(b.errors).not.toHaveBeenCalled();
  });
  it('rejects invalid browser position and timestamp',()=>{
    const b=browser();const stop=b.start();b.emit({...position,coords:{...position.coords,latitude:100}});b.emit({...position,timestamp:0});expect(b.samples).not.toHaveBeenCalled();stop();
  });
  it('accepts a valid synthetic browser sample',()=>{
    const b=browser();const stop=b.start();b.emit(position);expect(b.samples).toHaveBeenCalledWith({lat:0,lon:0,accuracy_m:2,heading_deg:null,speed_mps:null,timestamp:1000});stop();
  });
});
