import { it as test } from 'vitest';
import assert from 'node:assert/strict';
import { simulationStyle, simulationSummary, simulationPack } from '../../apps/web/src/modules/gps/earthSimulation';

test('historical aggregate totals by period, not individual tracks', () => {
  assert.equal(simulationSummary('2025-01').total, 120);
  assert.equal(simulationSummary('2025-02').total, 150);
  assert.throws(() => simulationSummary('2025-03' as never));
});
test('local styles use only embedded GeoJSON and have no provider URLs', () => {
  for (const mode of ['history','environment','geoart'] as const) {
    const style = simulationStyle('2025-01', mode);
    assert.equal(style.version, 8);
    assert.equal(style.sources.aggregate.type, 'geojson');
    assert.equal(style.sources.aggregate.data.features.length, 3);
    assert.doesNotMatch(JSON.stringify(style), /https?:|tiles|glyphs|sprite|registration|callsign|person/);
  }
  assert.throws(() => simulationStyle('2025-01','live' as never));
});
test('environment is simulated event intensity, never measured noise', () => {
  const pack = simulationPack('2025-01');
  assert.equal(pack.provenance, 'synthetic');
  assert.equal(pack.environmentUnit, 'simulated-events');
  assert.equal(pack.features.reduce((sum,f)=>sum+f.properties.count,0), 120);
  assert.ok(pack.features.every(f=>f.properties.count>=10));
});
test('geoart changes the visual style without modifying the dataset', () => {
  const history = simulationStyle('2025-02','history');
  const art = simulationStyle('2025-02','geoart');
  assert.deepEqual(history.sources, art.sources);
  assert.notDeepEqual(history.layers, art.layers);
});
