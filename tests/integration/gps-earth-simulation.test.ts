import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const page = readFileSync('apps/web/src/modules/gps/Gps4DPage.tsx', 'utf8');
const css = readFileSync('apps/web/src/modules/gps/gps4d.css', 'utf8');
describe('GPS GeoLab integration contract', () => {
 it('reuses MapLibre and exposes only explicit synthetic local data', () => {
  expect(page).toContain('instance.setStyle(simulated ? simulationStyle(');
  expect(page).toContain('GeoLab local');
  expect(page).toContain('no ruido medido ni estimación en dB');
  expect(page).toContain('Descargar GeoJSON simulado');
 });
 it('separates synthetic mode from GPS and navigation overlays', () => {
  expect(page).toContain('if (simulationRef.current) return;');
  expect(page).toContain('if (!simulationRef.current) renderRouteOn');
  expect(page).toContain('locationStop.current?.();');
  expect(css).toContain('.gps4d-simulation .maplibregl-marker');
 });
});
