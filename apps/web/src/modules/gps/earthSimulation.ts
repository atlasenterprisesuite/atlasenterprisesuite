/** Bounded, original synthetic fixtures. No real flight, location or provider data. */
export type SimulationPeriod = '2025-01' | '2025-02';
export type SimulationMode = 'history' | 'environment' | 'geoart';
const counts = { '2025-01': [40, 50, 30], '2025-02': [55, 60, 35] } as const;
const corridors = [
  { zone: 'A–B', coordinates: [[-8, -3], [-4, 2], [0, 4]] },
  { zone: 'B–C', coordinates: [[0, 4], [4, 2], [8, -3]] },
  { zone: 'A–C', coordinates: [[-8, -3], [0, -5], [8, -3]] }
] as const;

export function simulationPack(period: SimulationPeriod) {
  if (!Object.prototype.hasOwnProperty.call(counts, period)) throw new RangeError('Unknown synthetic period');
  return {
    type: 'FeatureCollection' as const,
    provenance: 'synthetic' as const,
    environmentUnit: 'simulated-events' as const,
    period,
    features: corridors.map((route, i) => ({
      type: 'Feature' as const,
      properties: { zone: route.zone, count: counts[period][i] },
      geometry: { type: 'LineString' as const, coordinates: route.coordinates.map(point => [...point]) }
    }))
  };
}

export function simulationSummary(period: SimulationPeriod) {
  const pack = simulationPack(period);
  return {
    total: pack.features.reduce((sum, feature) => sum + feature.properties.count, 0),
    rows: pack.features.map(feature => feature.properties)
  };
}

export function simulationStyle(period: SimulationPeriod, mode: SimulationMode) {
  if (!['history', 'environment', 'geoart'].includes(mode)) throw new RangeError('Unknown simulation mode');
  const pack = simulationPack(period);
  const environment = mode === 'environment';
  const art = mode === 'geoart';
  return {
    version: 8 as const,
    metadata: { 'atlas:synthetic': true },
    sources: { aggregate: { type: 'geojson' as const, data: pack, attribution: 'ATLAS synthetic demonstration; not actual geography or measured noise.' } },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': art ? '#15132c' : '#101d2c' } },
      { id: 'aggregate-halo', type: 'line', source: 'aggregate',
        paint: { 'line-color': environment ? '#f59e0b' : '#38bdf8', 'line-opacity': 0.24, 'line-width': ['interpolate', ['linear'], ['get', 'count'], 10, 5, 60, environment ? 36 : 16], 'line-blur': 3 } },
      { id: 'aggregate-corridors', type: 'line', source: 'aggregate',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': art ? '#f0abfc' : environment ? '#fbbf24' : '#67e8f9', 'line-width': ['interpolate', ['linear'], ['get', 'count'], 10, 1, 60, 6] } }
    ]
  };
}
