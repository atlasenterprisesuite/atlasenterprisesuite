import { describe, expect, it } from 'vitest';
import {
  adaptNativeReadiness,
  adaptProviderToCreativeEngine,
  rankCreativeEngines
} from '../../packages/creator/creative_engine';

describe('ATLAS Creative Engine domain', () => {
  it('maps an unconfigured external video provider without inventing readiness', () => {
    const engine = adaptProviderToCreativeEngine({
      providerId: 'seedance',
      displayName: 'Seedance',
      connectionState: 'unconfigured',
      capability: null,
      estimatedCost: null,
      lastVerifiedAt: null
    });
    expect(engine.engineId).toBe('provider:seedance');
    expect(engine.executionClass).toBe('byo-provider');
    expect(engine.connectionState).toBe('unconfigured');
    expect(engine.mediaKinds).toEqual(['video']);
    expect(engine.ready).toBe(false);
  });

  it('maps verified ATLAS native readiness as zero-cost self-hosted video', () => {
    const engine = adaptNativeReadiness({
      ok: true,
      renderer: 'atlas-native',
      billing_class: 'zero-cost',
      execution: 'self-hosted',
      native: { state: 'ready', capabilities: ['motion-composition-v1'] }
    });
    expect(engine.engineId).toBe('atlas-native');
    expect(engine.executionClass).toBe('self-hosted');
    expect(engine.connectionState).toBe('ready');
    expect(engine.ready).toBe(true);
    expect(engine.mediaKinds).toContain('video');
  });

  it('orders lower-cost execution classes ahead of paid providers', () => {
    const ranked = rankCreativeEngines([
      { engineId: 'paid:x', displayName: 'Paid X', executionClass: 'paid-provider', connectionState: 'ready', ready: true, mediaKinds: ['image'], capabilityNotes: [], lastVerifiedAt: '2026-09-15T12:00:00Z' },
      { engineId: 'prompt-export', displayName: 'Prompt Export', executionClass: 'prompt-export-only', connectionState: 'ready', ready: true, mediaKinds: ['image'], capabilityNotes: [], lastVerifiedAt: '2026-09-15T12:00:00Z' },
      { engineId: 'browser:image', displayName: 'Browser Image', executionClass: 'browser-local', connectionState: 'ready', ready: true, mediaKinds: ['image'], capabilityNotes: [], lastVerifiedAt: '2026-09-15T12:00:00Z' }
    ], 'image');
    expect(ranked.map(value => value.engineId)).toEqual(['browser:image', 'prompt-export', 'paid:x']);
  });
});

describe('Creative Engine fail-closed ranking', () => {
  const engine = {
    engineId: 'browser:image', displayName: 'Browser Image',
    executionClass: 'browser-local' as const, connectionState: 'ready' as const,
    ready: true, mediaKinds: ['image' as const], capabilityNotes: [],
    lastVerifiedAt: '2026-09-15T12:00:00Z'
  };
  it('does not promote contradictory readiness', () => {
    const ranked = rankCreativeEngines([{ ...engine, connectionState: 'error' }], 'image');
    expect(ranked[0].ready).toBe(false);
  });
  it('deduplicates identical engine registrations', () => {
    expect(rankCreativeEngines([engine, { ...engine }], 'image')).toHaveLength(1);
  });
  it('blocks conflicting registrations regardless of input order', () => {
    const conflict = { ...engine, ready: false, connectionState: 'error' as const };
    for (const entries of [[engine, conflict], [conflict, engine]]) {
      const ranked = rankCreativeEngines(entries, 'image');
      expect(ranked).toHaveLength(1);
      expect(ranked[0].ready).toBe(false);
    }
  });
  it('does not mutate the input', () => {
    const input = { ...engine, connectionState: 'error' as const };
    rankCreativeEngines([input], 'image');
    expect(input.ready).toBe(true);
  });
});
