import type { ProviderReadiness } from './types.ts';

export type CreativeMediaKind = 'image' | 'video' | 'music' | 'voice' | 'sfx' | 'graphic' | 'template';

export type CreativeExecutionClass =
  | 'browser-local'
  | 'local-compute'
  | 'self-hosted'
  | 'free-tier'
  | 'byo-provider'
  | 'prompt-export-only'
  | 'paid-provider';

export type CreativeEngineId = string;

export type CreativeEngineConnectionState =
  | 'unconfigured'
  | 'configured-unverified'
  | 'ready'
  | 'unavailable'
  | 'insufficient-credit'
  | 'error';

export type CreativeEngineReadiness = {
  engineId: CreativeEngineId;
  displayName: string;
  executionClass: CreativeExecutionClass;
  connectionState: CreativeEngineConnectionState;
  ready: boolean;
  mediaKinds: CreativeMediaKind[];
  capabilityNotes: string[];
  lastVerifiedAt: string | null;
};

export const CREATIVE_EXECUTION_ORDER: readonly CreativeExecutionClass[] = [
  'browser-local',
  'local-compute',
  'self-hosted',
  'free-tier',
  'byo-provider',
  'prompt-export-only',
  'paid-provider'
];

export function adaptProviderToCreativeEngine(provider: ProviderReadiness): CreativeEngineReadiness {
  return {
    engineId: `provider:${provider.providerId}`,
    displayName: provider.displayName,
    executionClass: 'byo-provider',
    connectionState: provider.connectionState,
    ready: provider.connectionState === 'ready',
    mediaKinds: ['video'],
    capabilityNotes: provider.capability
      ? [
          `modes:${provider.capability.modes.join(',')}`,
          `resolutions:${provider.capability.resolutions.join(',')}`
        ]
      : [],
    lastVerifiedAt: provider.lastVerifiedAt
  };
}

export function adaptNativeReadiness(value: {
  ok: true;
  renderer: 'atlas-native';
  billing_class: 'zero-cost';
  execution: 'self-hosted';
  native: { state: string; capabilities?: string[] };
}): CreativeEngineReadiness {
  const ready = value.native.state === 'ready';
  return {
    engineId: value.renderer,
    displayName: 'ATLAS Native',
    executionClass: 'self-hosted',
    connectionState: ready ? 'ready' : 'unavailable',
    ready,
    mediaKinds: ['video'],
    capabilityNotes: value.native.capabilities ?? [],
    lastVerifiedAt: ready ? new Date().toISOString() : null
  };
}

export function rankCreativeEngines(
  engines: readonly CreativeEngineReadiness[],
  mediaKind: CreativeMediaKind
): CreativeEngineReadiness[] {
  const rank = new Map(CREATIVE_EXECUTION_ORDER.map((value, index) => [value, index]));
  const unique = new Map<CreativeEngineId, CreativeEngineReadiness>();
  const conflicts = new Set<CreativeEngineId>();
  for (const engine of engines) {
    const normalized = {
      ...engine,
      ready: engine.ready && engine.connectionState === 'ready'
    };
    const previous = unique.get(engine.engineId);
    if (!previous) {
      unique.set(engine.engineId, normalized);
    } else if (
      previous.executionClass !== normalized.executionClass ||
      previous.connectionState !== normalized.connectionState ||
      previous.ready !== normalized.ready ||
      previous.lastVerifiedAt !== normalized.lastVerifiedAt ||
      JSON.stringify([...previous.mediaKinds].sort()) !== JSON.stringify([...normalized.mediaKinds].sort()) ||
      JSON.stringify([...previous.capabilityNotes].sort()) !== JSON.stringify([...normalized.capabilityNotes].sort())
    ) {
      conflicts.add(engine.engineId);
      unique.set(engine.engineId, {
        ...previous,
        mediaKinds: [...new Set([...previous.mediaKinds, ...normalized.mediaKinds])],
        ready: false,
        connectionState: 'error',
        lastVerifiedAt: null
      });
    }
  }
  return [...unique.values()]
    .map(engine => conflicts.has(engine.engineId)
      ? { ...engine, ready: false, connectionState: 'error' as const, lastVerifiedAt: null }
      : engine)
    .filter(engine => engine.mediaKinds.includes(mediaKind))
    .sort((left, right) => {
      if (left.ready !== right.ready) return left.ready ? -1 : 1;
      return (rank.get(left.executionClass) ?? 99) - (rank.get(right.executionClass) ?? 99);
    });
}
