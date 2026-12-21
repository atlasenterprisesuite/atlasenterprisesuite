import { describe, expect, it } from 'vitest';
import { AUTOMOTIVE_CLAIMS, AUTOMOTIVE_MODELS, resolveAutomotiveClaim, buildAutomotiveDossier } from '../../apps/web/src/modules/automotive/automotive-evidence';

describe('ATLAS Automotive Intelligence — manufacturer evidence', () => {
  const now = new Date('2026-11-26T20:00:00Z');

  it('keeps confirmed model information separate from any specific photographed VIN', () => {
    expect(AUTOMOTIVE_MODELS).toHaveLength(2);
    expect(AUTOMOTIVE_MODELS[0].id).toBe('mclaren-720s-spider');
    expect(AUTOMOTIVE_MODELS.every((model) => !('vin' in model))).toBe(true);
  });

  it('conflicts instead of silently choosing between official 2.8 and 2.9 second figures', () => {
    const result = resolveAutomotiveClaim(AUTOMOTIVE_CLAIMS, 'mclaren-720s-spider', 'zero_to_100_seconds', now);
    expect(result.status).toBe('conflict');
    expect(result.values).toEqual([2.8, 2.9]);
    expect(result.sources).toHaveLength(2);
  });

  it('verifies unchanged manufacturer claims with traceable sources', () => {
    const result = resolveAutomotiveClaim(AUTOMOTIVE_CLAIMS, 'mclaren-720s-spider', 'power_bhp', now);
    expect(result.status).toBe('verified');
    expect(result.values).toEqual([710]);
    expect(result.sources[0].url).toContain('cars.mclaren.com');
  });

  it('fails closed on unavailable fields and non-manufacturer sources', () => {
    expect(resolveAutomotiveClaim(AUTOMOTIVE_CLAIMS, 'unknown-model', 'power_bhp', now).status).toBe('unverified');
    expect(resolveAutomotiveClaim([
      { modelId: 'mclaren-720s-spider', key: 'power_bhp', value: 999, unit: 'bhp',
        source: { publisher: 'McLaren Automotive', url: 'https://mclaren.example.net/fake', section: 'Specs', checkedAt: '2026-11-26' } }
    ], 'mclaren-720s-spider', 'power_bhp', now).status).toBe('unverified');
  });

  it('rejects a forged value even when the attacker copies a real manufacturer URL', () => {
    const official = AUTOMOTIVE_CLAIMS.find((item) => item.modelId === 'mclaren-720s-spider' && item.key === 'power_bhp');
    expect(official).toBeDefined();
    const forged = { ...official!, value: 999 };
    const result = resolveAutomotiveClaim([forged], 'mclaren-720s-spider', 'power_bhp', now);
    expect(result.status).toBe('unverified');
    expect(result.values).toEqual([]);
  });

  it('fails closed when source verification is dated in the future', () => {
    const result = resolveAutomotiveClaim([
      { modelId: 'mclaren-720s-spider', key: 'power_bhp', value: 710, unit: 'bhp',
        source: { publisher: 'McLaren Automotive', url: 'https://cars.mclaren.com/gl_en/legacy/720s-spider', section: 'Overview', checkedAt: '2027-01-01' } }
    ], 'mclaren-720s-spider', 'power_bhp', now);
    expect(result.status).toBe('unverified');
  });
});

describe('Automotive dossier reconciliation', () => {
  const now = new Date('2026-11-28T13:00:00Z');
  it('retains conflicting figures and both sources', () => {
    const c = buildAutomotiveDossier('mclaren-720s-spider', now)!.claims.find(x => x.key === 'zero_to_100_seconds')!;
    expect(c.status).toBe('conflict');
    expect(c.values).toEqual([2.8, 2.9]);
    expect(c.sources).toHaveLength(2);
  });
  it('fails closed on unknown models', () => {
    expect(buildAutomotiveDossier('unknown', now)).toBeNull();
  });
  it('fails closed on future evidence or invalid date', () => {
    expect(buildAutomotiveDossier('mclaren-720s-spider', new Date('2026-11-25'))).toBeNull();
    expect(buildAutomotiveDossier('mclaren-720s-spider', new Date('invalid'))).toBeNull();
  });
  it('does not assert an individual identity, photo, pricing or AI inference', () => {
    const d = buildAutomotiveDossier('mclaren-750s-spider', now)!;
    expect(d.identification).toEqual({method:'human-selected-candidate',visualRecognitionPerformed:false,vinVerified:false,confidencePercent:null});
    expect(d.marketPriceUsd).toBeNull();
    expect(d.photoIncluded).toBe(false);
    expect(d.claims).toHaveLength(4);
    expect(d.claims.every(x => x.status === 'verified')).toBe(true);
  });
  it('does not expose mutable references to canonical sources', () => {
    const d = buildAutomotiveDossier('mclaren-750s-spider', now)!;
    d.claims[0].sources[0].url = 'https://example.invalid';
    expect(buildAutomotiveDossier('mclaren-750s-spider', now)!.claims[0].sources[0].url).toContain('cars.mclaren.com');
  });
});

describe('RUN 018 — canonical evidence integrity regression', () => {
  const now = new Date('2026-11-28T13:00:00Z');
  const modelId = 'mclaren-720s-spider';
  const key = 'zero_to_100_seconds' as const;
  it('does not certify a conflict when a known contradictory record is omitted', () => {
    const subset = AUTOMOTIVE_CLAIMS.filter(x => !(x.modelId === modelId && x.key === key && x.value === 2.9));
    expect(resolveAutomotiveClaim(subset, modelId, key, now)).toEqual({ status:'unverified', values:[], sources:[] });
  });
  it('returns defensive copies of canonical claim sources', () => {
    const r = resolveAutomotiveClaim(AUTOMOTIVE_CLAIMS, modelId, key, now);
    const original = r.sources[0].url;
    r.sources[0].url = 'https://example.invalid';
    expect(resolveAutomotiveClaim(AUTOMOTIVE_CLAIMS, modelId, key, now).sources[0].url).toBe(original);
  });
  it('freezes model metadata and canonical claim sources at runtime', () => {
    expect(Object.isFrozen(AUTOMOTIVE_MODELS)).toBe(true);
    expect(Object.isFrozen(AUTOMOTIVE_MODELS[0])).toBe(true);
    expect(Object.isFrozen(AUTOMOTIVE_CLAIMS)).toBe(true);
    expect(Object.isFrozen(AUTOMOTIVE_CLAIMS[0])).toBe(true);
    expect(Object.isFrozen(AUTOMOTIVE_CLAIMS[0].source)).toBe(true);
    expect(Reflect.set(AUTOMOTIVE_MODELS[0], 'name', 'tampered')).toBe(false);
    expect(buildAutomotiveDossier(modelId, now)?.model.name).toBe('720S Spider');
  });
  it('deduplicates repeated records without dropping the known conflict', () => {
    const r = resolveAutomotiveClaim([...AUTOMOTIVE_CLAIMS, ...AUTOMOTIVE_CLAIMS], modelId, key, now);
    expect(r.status).toBe('conflict');
    expect(r.values).toEqual([2.8, 2.9]);
    expect(r.sources).toHaveLength(2);
  });
});
