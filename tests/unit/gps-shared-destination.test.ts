import { describe, expect, it } from 'vitest';
import { parseSharedGpsDestination } from '../../apps/web/src/modules/gps/gpsDomain';

describe('RUN 020 — canonical GPS shared destination', () => {
  it.each(['', '?lat=1', '?lon=2', '?lat=&lon=2', '?lat=%20&lon=2', '?lat=1&lat=2&lon=3', '?lat=91&lon=0', '?lat=0&lon=181', '?lat=NaN&lon=0'])('rejects incomplete or invalid query %s', query => {
    expect(parseSharedGpsDestination(query)).toBeNull();
  });
  it('allows explicitly supplied zero coordinates', () => {
    expect(parseSharedGpsDestination('?lat=0&lon=0')).toEqual({lat:0,lon:0,label:'Destino compartido'});
  });
  it('preserves a valid synthetic shared destination', () => {
    expect(parseSharedGpsDestination('?lat=12.5&lon=-20.5&label=Test')).toEqual({lat:12.5,lon:-20.5,label:'Test'});
  });
});
