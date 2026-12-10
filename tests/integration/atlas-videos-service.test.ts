// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { AtlasOrchestrator, InMemoryPersistence } from '../../packages/ai-core/src';
import { ToolExecutor } from '../../packages/atlas-mcp/src';
import type { AtlasActor } from '../../packages/governance/src';
import { createVideosService } from '../../apps/atlas-orchestrator/src/videos/service';

const scope = { tenantId: 'tenant-a', organizationId: 'org-a' };
const ORG = 'org-a';
const SUPABASE_URL = 'https://test.supabase.co';
const API_KEY = 'atk_live_testkey';

const analyst: AtlasActor = {
  actorId: 'atlas-gemini-analyst',
  kind: 'agent',
  scope,
  permissions: ['ai.videos.read'],
};

type FetchCall = { url: string; init: RequestInit | undefined };

function cannedFetch() {
  const calls: FetchCall[] = [];
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const parsed = new URL(url);
    const op = parsed.searchParams.get('api');
    const bodies: Record<string, Record<string, unknown>> = {
      productions: { ok: true, organization_id: ORG, productions: [{ id: 'prod-1', status: 'completed' }], limit: 50, offset: 0, count: 1 },
      production: { ok: true, organization_id: ORG, production: { id: 'prod-1' }, jobs: [], assets: [] },
      assets: { ok: true, organization_id: ORG, assets: [{ id: 'asset-1', media_type: 'video' }], media_type: 'video', count: 1 },
      'asset-preview': { ok: true, organization_id: ORG, kind: 'asset', asset: { id: 'asset-1' }, signed_url: 'https://signed.example/asset-1', expires_in: 900 },
      recordings: { ok: true, organization_id: ORG, recordings: [{ id: 'rec-1' }], limit: 50, offset: 0, count: 1 },
      providers: { ok: true, organization_id: ORG, providers: [{ providerId: 'atlas-native', connectionState: 'configured-unverified' }], native: { configured: true, billing_class: 'zero-cost' } },
    };
    const body = bodies[op ?? ''] ?? { ok: false, error: 'not_found' };
    return new Response(JSON.stringify(body), { status: op && bodies[op] ? 200 : 404, headers: { 'content-type': 'application/json' } });
  });
  return { fetchFn, calls };
}

function buildService(overrides: {
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
  audit?: (event: Record<string, unknown>) => void | Promise<void>;
} = {}) {
  const persistence = new InMemoryPersistence();
  const { fetchFn } = cannedFetch();
  const service = createVideosService({
    env: overrides.env ?? { SUPABASE_URL, ATLAS_VIDEOS_API_KEY: API_KEY },
    scope,
    persistence,
    fetchFn: (overrides.fetchFn ?? fetchFn) as never,
    audit: overrides.audit,
  });
  const orchestrator = new AtlasOrchestrator({ persistence });
  const executor = new ToolExecutor({ orchestrator, persistence, operations: service.operations });
  return { service, persistence, executor };
}

describe('ATLAS Videos service (integration)', () => {
  it('lists productions through the Edge Function with filters and pagination', async () => {
    const { fetchFn, calls } = cannedFetch();
    const { executor, persistence } = buildService({ fetchFn: fetchFn as never });
    const result = await executor.execute('atlas.videos.list', { status: 'completed', limit: 10, offset: 0 }, analyst) as Record<string, unknown>;
    expect(result.ok).toBe(true);
    expect((result.productions as Array<Record<string, unknown>>)[0].id).toBe('prod-1');
    expect(result.trace_id).toBeTruthy();
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe(`${SUPABASE_URL}/functions/v1/atlas-videos`);
    expect(url.searchParams.get('api')).toBe('productions');
    expect(url.searchParams.get('status')).toBe('completed');
    expect(url.searchParams.get('limit')).toBe('10');
    expect((calls[0].init?.headers as Record<string, string>).authorization).toBe(`Bearer ${API_KEY}`);
    const events = await persistence.listEvents(scope, String(result.trace_id));
    expect(events.length).toBe(1);
    expect(events[0].type).toBe('atlas.videos.list');
    expect(events[0].outcome).toBe('success');
  });

  it('reads one production with jobs and assets', async () => {
    const { executor } = buildService();
    const result = await executor.execute('atlas.videos.read', { production_id: 'prod-1' }, analyst) as Record<string, unknown>;
    expect(result.ok).toBe(true);
    expect((result.production as Record<string, unknown>).id).toBe('prod-1');
    expect(result.jobs).toEqual([]);
  });

  it('lists video assets with media_type=video forced', async () => {
    const { fetchFn, calls } = cannedFetch();
    const { executor } = buildService({ fetchFn: fetchFn as never });
    const result = await executor.execute('atlas.videos.assets', { production_id: 'prod-1' }, analyst) as Record<string, unknown>;
    expect((result.assets as Array<Record<string, unknown>>)[0].media_type).toBe('video');
    const url = new URL(calls[0].url);
    expect(url.searchParams.get('api')).toBe('assets');
    expect(url.searchParams.get('media_type')).toBe('video');
    expect(url.searchParams.get('production_id')).toBe('prod-1');
  });

  it('lists recordings and providers', async () => {
    const { fetchFn, calls } = cannedFetch();
    const { executor } = buildService({ fetchFn: fetchFn as never });
    const rec = await executor.execute('atlas.videos.recordings', {}, analyst) as Record<string, unknown>;
    expect((rec.recordings as Array<Record<string, unknown>>)[0].id).toBe('rec-1');
    const prov = await executor.execute('atlas.videos.providers', {}, analyst) as Record<string, unknown>;
    expect((prov.providers as Array<Record<string, unknown>>)[0].providerId).toBe('atlas-native');
    expect(calls.map((call) => new URL(call.url).searchParams.get('api'))).toEqual(['recordings', 'providers']);
  });

  it('previews an asset and audits the preview', async () => {
    const { executor, persistence } = buildService();
    const result = await executor.execute('atlas.videos.preview', { asset_id: 'asset-1' }, analyst) as Record<string, unknown>;
    expect(result.signed_url).toBe('https://signed.example/asset-1');
    const events = await persistence.listEvents(scope, String(result.trace_id));
    expect(events.length).toBe(1);
    expect(events[0].type).toBe('atlas.videos.preview');
    expect((events[0].payload as Record<string, unknown>).kind).toBe('asset');
  });

  it('fails closed when the Edge Function returns another organization', async () => {
    const fetchFn = vi.fn(async () => new Response(JSON.stringify({ ok: true, organization_id: 'org-other', productions: [] }), { status: 200 }));
    const audited: Array<Record<string, unknown>> = [];
    const { executor } = buildService({
      fetchFn: fetchFn as never,
      audit: async (event) => { audited.push(event); },
    });
    await expect(executor.execute('atlas.videos.list', {}, analyst)).rejects.toThrowError(/organization_mismatch/);
    expect(audited.length).toBe(1);
    expect(audited[0].type).toBe('atlas.videos.list');
    expect(audited[0].outcome).toBe('failed');
  });

  it('fails closed when the videos adapter is not configured', async () => {
    const { executor } = buildService({ env: { SUPABASE_URL, ATLAS_VIDEOS_API_KEY: undefined } });
    await expect(executor.execute('atlas.videos.providers', {}, analyst)).rejects.toThrowError(
      /ATLAS videos adapter is not configured/,
    );
  });

  it('rejects invalid arguments before calling the Edge Function', async () => {
    const { fetchFn, calls } = cannedFetch();
    const { executor } = buildService({ fetchFn: fetchFn as never });
    await expect(executor.execute('atlas.videos.list', { limit: 0 }, analyst)).rejects.toThrowError(/limit/);
    expect(calls).toHaveLength(0);
  });
});
