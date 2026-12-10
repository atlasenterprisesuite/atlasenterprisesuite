// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  PRODUCTION_STATUSES,
  VIDEOS_API_SCOPE,
  VIDEOS_OPERATIONS,
  VideosApiError,
  executeVideosOperation,
  type VideosAuditEvent,
  type VideosDataPort,
} from '../../supabase/functions/_shared/atlas-videos-api';

const ORG = 'org-a';
const USER = 'user-1';

const productions = [
  { id: 'prod-1', organization_id: ORG, title: 'Launch film', status: 'completed', updated_at: '2026-12-01T00:00:00Z' },
  { id: 'prod-2', organization_id: ORG, title: 'Draft reel', status: 'draft', updated_at: '2026-12-02T00:00:00Z' },
  { id: 'prod-3', organization_id: ORG, title: 'Blocked cut', status: 'blocked', updated_at: '2026-12-03T00:00:00Z' },
];
const jobs = [
  { id: 'job-1', production_id: 'prod-1', provider_id: 'atlas-native', status: 'completed' },
  { id: 'job-2', production_id: 'prod-1', provider_id: 'veo', status: 'failed', error_code: 'provider_adapter_not_configured' },
];
const assets = [
  { id: 'asset-1', production_id: 'prod-1', media_type: 'video', mime_type: 'video/mp4', storage_path: 'creator-assets/org-a/prod-1/job-1.mp4' },
  { id: 'asset-2', production_id: 'prod-1', media_type: 'image', mime_type: 'image/png', storage_path: 'creator-assets/org-a/prod-1/cover.png' },
  { id: 'asset-3', production_id: 'prod-2', media_type: 'video', mime_type: 'video/mp4', storage_path: 'creator-assets/org-a/prod-2/job-9.mp4' },
];
const recordings = [
  { id: 'rec-1', organization_id: ORG, language: 'es', mime_type: 'video/mp4', file_size_bytes: 1234, duration_seconds: 30, source: 'teleprompter', created_at: '2026-12-01T00:00:00Z' },
  { id: 'rec-2', organization_id: ORG, language: 'en', mime_type: 'video/webm', file_size_bytes: 2345, duration_seconds: 45, source: 'teleprompter', created_at: '2026-12-02T00:00:00Z' },
];
const providers = [
  { providerId: 'seedance', displayName: 'Seedance', connectionState: 'unconfigured', capability: null, estimatedCost: null, lastVerifiedAt: null },
  { providerId: 'veo', displayName: 'Veo', connectionState: 'unconfigured', capability: null, estimatedCost: null, lastVerifiedAt: null },
];

function fakeData(overrides: Partial<VideosDataPort> = {}): VideosDataPort & { calls: Record<string, unknown[]> } {
  const calls: Record<string, unknown[]> = {};
  const record = (name: string, args: unknown[]) => {
    (calls[name] ??= []).push(args);
  };
  return {
    calls,
    listProductions: async (orgId: string, options?: { status?: string; limit?: number; offset?: number }) => {
      record('listProductions', [orgId, options]);
      if (orgId !== ORG) throw Object.assign(new Error('persistence_failed'), { code: 'persistence_failed', status: 500 });
      let rows = [...productions];
      if (options?.status) rows = rows.filter((row) => row.status === options.status);
      const offset = options?.offset ?? 0;
      const limit = options?.limit ?? 50;
      return rows.slice(offset, offset + limit);
    },
    getProduction: async (orgId: string, productionId: string) => {
      record('getProduction', [orgId, productionId]);
      const row = productions.find((item) => item.id === productionId);
      if (!row) throw Object.assign(new Error('production_not_found'), { code: 'production_not_found', status: 404 });
      return row;
    },
    listGenerationJobs: async (orgId: string, productionId: string) => {
      record('listGenerationJobs', [orgId, productionId]);
      return jobs.filter((job) => job.production_id === productionId);
    },
    listAssets: async (orgId: string, productionId?: string, mediaType?: string) => {
      record('listAssets', [orgId, productionId, mediaType]);
      let rows = [...assets];
      if (productionId) rows = rows.filter((row) => row.production_id === productionId);
      if (mediaType) rows = rows.filter((row) => row.media_type === mediaType);
      return rows;
    },
    createAssetPreview: async (orgId: string, assetId: string) => {
      record('createAssetPreview', [orgId, assetId]);
      const asset = assets.find((item) => item.id === assetId);
      if (!asset) throw Object.assign(new Error('asset_not_found'), { code: 'asset_not_found', status: 404 });
      return { asset, signedUrl: `https://signed.example/${assetId}?x=1`, expiresIn: 900 };
    },
    listRecordings: async (orgId: string, options?: { limit?: number; offset?: number }) => {
      record('listRecordings', [orgId, options]);
      const offset = options?.offset ?? 0;
      const limit = options?.limit ?? 50;
      return recordings.slice(offset, offset + limit);
    },
    createRecordingDownload: async (orgId: string, recordingId: string) => {
      record('createRecordingDownload', [orgId, recordingId]);
      const row = recordings.find((item) => item.id === recordingId);
      if (!row) throw Object.assign(new Error('recording_not_found'), { code: 'recording_not_found', status: 404 });
      return { recording: row, signedUrl: `https://signed.example/${recordingId}?x=1`, expiresIn: 900 };
    },
    listProviderReadiness: async () => {
      record('listProviderReadiness', [ORG]);
      return providers;
    },
    ...overrides,
  };
}

async function run(
  operation: string,
  params: Record<string, unknown> = {},
  options: { data?: VideosDataPort; nativeConfigured?: boolean; audit?: (event: VideosAuditEvent) => void | Promise<void> } = {},
) {
  return executeVideosOperation({
    operation: operation as never,
    params,
    orgId: ORG,
    userId: USER,
    data: options.data ?? fakeData(),
    nativeConfigured: options.nativeConfigured ?? false,
    audit: options.audit,
  });
}

describe('ATLAS Videos pure operation layer', () => {
  it('exposes exactly the six read-only operations with the videos.read scope', () => {
    expect(VIDEOS_OPERATIONS).toEqual(['productions', 'production', 'assets', 'asset-preview', 'recordings', 'providers']);
    expect(VIDEOS_API_SCOPE).toBe('videos.read');
    expect(PRODUCTION_STATUSES).toContain('draft');
    expect(PRODUCTION_STATUSES).toContain('completed');
  });

  it('lists productions with status filter and pagination, always org-scoped', async () => {
    const data = fakeData();
    const result = await run('productions', { status: 'draft', limit: 1, offset: 0 }, { data }) as Record<string, unknown>;
    expect(result.ok).toBe(true);
    expect(result.organization_id).toBe(ORG);
    expect(result.productions).toHaveLength(1);
    expect((result.productions as Array<Record<string, unknown>>)[0].id).toBe('prod-2');
    expect(result.limit).toBe(1);
    expect(result.offset).toBe(0);
    expect(result.count).toBe(1);
    expect(data.calls.listProductions[0]).toEqual([ORG, { status: 'draft', limit: 1, offset: 0 }]);
  });

  it('lists productions by production_id through the single-production path', async () => {
    const data = fakeData();
    const result = await run('productions', { production_id: 'prod-1' }, { data }) as Record<string, unknown>;
    expect((result.productions as Array<Record<string, unknown>>).map((row) => row.id)).toEqual(['prod-1']);
    expect(data.calls.getProduction[0]).toEqual([ORG, 'prod-1']);
  });

  it('rejects an unknown production status and out-of-range pagination', async () => {
    await expect(run('productions', { status: 'aired' })).rejects.toMatchObject({ code: 'invalid_status' });
    await expect(run('productions', { limit: 0 })).rejects.toMatchObject({ code: 'invalid_pagination' });
    await expect(run('productions', { limit: 101 })).rejects.toMatchObject({ code: 'invalid_pagination' });
    await expect(run('productions', { limit: 1.5 })).rejects.toMatchObject({ code: 'invalid_pagination' });
    await expect(run('productions', { offset: -1 })).rejects.toMatchObject({ code: 'invalid_pagination' });
  });

  it('reads one production with its jobs and assets', async () => {
    const data = fakeData();
    const result = await run('production', { production_id: 'prod-1' }, { data }) as Record<string, unknown>;
    expect(result.ok).toBe(true);
    expect((result.production as Record<string, unknown>).id).toBe('prod-1');
    expect(result.jobs).toHaveLength(2);
    expect((result.assets as Array<Record<string, unknown>>).map((row) => row.id)).toEqual(['asset-1', 'asset-2']);
    expect(data.calls.listGenerationJobs[0]).toEqual([ORG, 'prod-1']);
  });

  it('requires production_id for the production operation', async () => {
    await expect(run('production', {})).rejects.toMatchObject({ code: 'production_id_required' });
    await expect(run('production', { production_id: '  ' })).rejects.toMatchObject({ code: 'production_id_required' });
  });

  it('lists video assets only by default and filters by production', async () => {
    const data = fakeData();
    const result = await run('assets', { production_id: 'prod-1' }, { data }) as Record<string, unknown>;
    expect((result.assets as Array<Record<string, unknown>>).map((row) => row.id)).toEqual(['asset-1']);
    expect(result.media_type).toBe('video');
    expect(data.calls.listAssets[0]).toEqual([ORG, 'prod-1', 'video']);
  });

  it('rejects an unknown media type for assets', async () => {
    await expect(run('assets', { media_type: 'pdf' })).rejects.toMatchObject({ code: 'invalid_media_type' });
  });

  it('previews an asset with a signed URL and audits the preview', async () => {
    const audit = vi.fn();
    const result = await run('asset-preview', { asset_id: 'asset-1' }, { audit }) as Record<string, unknown>;
    expect(result.ok).toBe(true);
    expect(result.kind).toBe('asset');
    expect(result.signed_url).toContain('asset-1');
    expect(result.expires_in).toBe(900);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0]).toMatchObject({ action: 'creator.asset.previewed', recordId: 'asset-1' });
  });

  it('previews a recording with a signed URL and audits the download', async () => {
    const audit = vi.fn();
    const result = await run('asset-preview', { recording_id: 'rec-1' }, { audit }) as Record<string, unknown>;
    expect(result.ok).toBe(true);
    expect(result.kind).toBe('recording');
    expect(result.signed_url).toContain('rec-1');
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0]).toMatchObject({ action: 'creator.teleprompter.recording_downloaded', recordId: 'rec-1' });
  });

  it('requires exactly one preview target', async () => {
    await expect(run('asset-preview', {})).rejects.toMatchObject({ code: 'preview_target_required' });
    await expect(run('asset-preview', { asset_id: 'asset-1', recording_id: 'rec-1' })).rejects.toMatchObject({ code: 'preview_target_ambiguous' });
  });

  it('lists teleprompter recordings with pagination', async () => {
    const data = fakeData();
    const result = await run('recordings', { limit: 1, offset: 1 }, { data }) as Record<string, unknown>;
    expect((result.recordings as Array<Record<string, unknown>>).map((row) => row.id)).toEqual(['rec-2']);
    expect(result.count).toBe(1);
    expect(data.calls.listRecordings[0]).toEqual([ORG, { limit: 1, offset: 1 }]);
  });

  it('lists provider readiness with the five providers plus ATLAS Native', async () => {
    const result = await run('providers', {}, { nativeConfigured: true }) as Record<string, unknown>;
    const list = result.providers as Array<Record<string, unknown>>;
    expect(list.map((row) => row.providerId)).toEqual(['seedance', 'veo', 'atlas-native']);
    const native = list.find((row) => row.providerId === 'atlas-native') as Record<string, unknown>;
    expect(native.connectionState).toBe('configured-unverified');
    expect(native.estimatedCost).toBeNull();
    expect((result.native as Record<string, unknown>).billing_class).toBe('zero-cost');
    expect((result.native as Record<string, unknown>).configured).toBe(true);
  });

  it('reports ATLAS Native as unconfigured when the composer env is missing', async () => {
    const result = await run('providers', {}, { nativeConfigured: false }) as Record<string, unknown>;
    const list = result.providers as Array<Record<string, unknown>>;
    const native = list.find((row) => row.providerId === 'atlas-native') as Record<string, unknown>;
    expect(native.connectionState).toBe('unconfigured');
    expect((result.native as Record<string, unknown>).configured).toBe(false);
  });

  it('rejects an unknown operation', async () => {
    await expect(run('save', {})).rejects.toMatchObject({ code: 'unknown_operation' });
    await expect(run('publish', {})).rejects.toMatchObject({ code: 'unknown_operation' });
  });

  it('rejects injected organization and credential arguments', async () => {
    for (const key of ['organizationId', 'organization_id', 'org_id', 'tenant_id', 'authorization', 'token', '__proto__']) {
      await expect(run('productions', { [key]: 'x' })).rejects.toMatchObject({ code: 'forbidden_argument' });
    }
  });

  it('propagates data-layer errors with their code and status', async () => {
    await expect(run('production', { production_id: 'missing' })).rejects.toMatchObject({ code: 'production_not_found', status: 404 });
    const error = await run('production', { production_id: 'missing' }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(VideosApiError);
  });
});
