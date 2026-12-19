// Pure operation layer for the atlas-videos Edge Function (read-only v1).
//
// No imports: argument validation, dispatch and audit callbacks only. The
// data port is injected by the Deno wiring layer (supabase/functions/atlas-videos/index.ts),
// which binds it to repository.ts + recordings.ts — this module never touches
// Deno or the Supabase client, so it is unit-testable under Vitest.

export const VIDEOS_OPERATIONS = ['productions', 'production', 'assets', 'asset-preview', 'recordings', 'providers'] as const;
export type VideosOperation = (typeof VIDEOS_OPERATIONS)[number];

export const VIDEOS_API_SCOPE = 'videos.read' as const;

// creator_productions.status CHECK (20260912_creator_director.sql).
export const PRODUCTION_STATUSES = ['draft', 'validating', 'blocked', 'ready', 'submitting', 'generating', 'completed', 'failed'] as const;

const MEDIA_TYPES = ['image', 'video', 'audio'] as const;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export class VideosApiError extends Error {
  code: string;
  status: number;

  constructor(code: string, status = 400, message = code) {
    super(message);
    this.name = 'VideosApiError';
    this.code = code;
    this.status = status;
  }
}

function fail(code: string, status = 400): VideosApiError {
  return new VideosApiError(code, status);
}

// Keys a caller must never be able to inject: the organization always comes
// from the authenticated API key, never from the request.
const FORBIDDEN_ARGUMENTS = new Set([
  'organizationId',
  'organization_id',
  'org_id',
  'tenantId',
  'tenant_id',
  'authorization',
  'token',
  '__proto__',
]);

export interface VideosDataPort {
  listProductions(orgId: string, options?: { status?: string; limit?: number; offset?: number }): Promise<unknown[]>;
  getProduction(orgId: string, productionId: string): Promise<unknown>;
  listGenerationJobs(orgId: string, productionId: string): Promise<unknown[]>;
  listAssets(orgId: string, productionId?: string, mediaType?: string): Promise<unknown[]>;
  createAssetPreview(orgId: string, assetId: string): Promise<{ asset: unknown; signedUrl: string; expiresIn: number }>;
  listRecordings(orgId: string, options?: { limit?: number; offset?: number }): Promise<unknown[]>;
  createRecordingDownload(orgId: string, recordingId: string): Promise<{ recording: unknown; signedUrl: string; expiresIn: number }>;
  listProviderReadiness(orgId: string): Promise<unknown[]>;
}

export interface VideosAuditEvent {
  action: string;
  recordId: string | null;
  payload: Record<string, unknown>;
}

export interface VideosOperationInput {
  operation: VideosOperation;
  params: Record<string, unknown>;
  orgId: string;
  userId: string;
  data: VideosDataPort;
  audit?: (event: VideosAuditEvent) => void | Promise<void>;
  // True when ATLAS_NATIVE_COMPOSER_URL + token are present. The live /health
  // probe stays in atlas-creator-native readiness; this flag only says the
  // composer is configured, so the native entry is 'configured-unverified'.
  nativeConfigured: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseLimit(raw: unknown): number {
  const value = typeof raw === 'string' ? Number(raw) : raw;
  if (raw === undefined) return DEFAULT_LIMIT;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_LIMIT) {
    throw fail('invalid_pagination', 400);
  }
  return value;
}

function parseOffset(raw: unknown): number {
  const value = typeof raw === 'string' ? Number(raw) : raw;
  if (raw === undefined) return 0;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw fail('invalid_pagination', 400);
  }
  return value;
}

function requiredId(params: Record<string, unknown>, key: string, code: string): string {
  const value = params[key];
  if (typeof value !== 'string' || value.trim() === '') throw fail(code, 422);
  return value.trim();
}

function optionalId(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') throw fail(`${key}_invalid`, 422);
  return value.trim();
}

export async function executeVideosOperation(input: VideosOperationInput): Promise<Record<string, unknown>> {
  const { operation, params, orgId, data, audit, nativeConfigured } = input;
  try {
    if (!VIDEOS_OPERATIONS.includes(operation)) throw fail('unknown_operation', 404);
    if (!isPlainObject(params)) throw fail('invalid_arguments', 400);
    for (const key of Object.keys(params)) {
      if (FORBIDDEN_ARGUMENTS.has(key)) throw fail('forbidden_argument', 403);
    }

    const base = { ok: true, organization_id: orgId };

    if (operation === 'productions') {
      const limit = parseLimit(params.limit);
      const offset = parseOffset(params.offset);
      const productionId = optionalId(params, 'production_id');
      if (productionId) {
        const production = await data.getProduction(orgId, productionId);
        return { ...base, productions: [production], limit: 1, offset: 0, count: 1 };
      }
      const status = params.status === undefined ? undefined : String(params.status);
      if (status !== undefined && !(PRODUCTION_STATUSES as readonly string[]).includes(status)) {
        throw fail('invalid_status', 400);
      }
      const productions = await data.listProductions(orgId, { status, limit, offset });
      return { ...base, productions, limit, offset, count: productions.length };
    }

    if (operation === 'production') {
      const productionId = requiredId(params, 'production_id', 'production_id_required');
      const production = await data.getProduction(orgId, productionId);
      const jobs = await data.listGenerationJobs(orgId, productionId);
      const assets = await data.listAssets(orgId, productionId);
      return { ...base, production, jobs, assets };
    }

    if (operation === 'assets') {
      const productionId = optionalId(params, 'production_id');
      const mediaType = params.media_type === undefined ? 'video' : String(params.media_type);
      if (!(MEDIA_TYPES as readonly string[]).includes(mediaType)) throw fail('invalid_media_type', 400);
      const assets = await data.listAssets(orgId, productionId, mediaType);
      return { ...base, assets, media_type: mediaType, count: assets.length };
    }

    if (operation === 'asset-preview') {
      const assetId = optionalId(params, 'asset_id');
      const recordingId = optionalId(params, 'recording_id');
      if (!assetId && !recordingId) throw fail('preview_target_required', 422);
      if (assetId && recordingId) throw fail('preview_target_ambiguous', 422);
      if (assetId) {
        const result = await data.createAssetPreview(orgId, assetId);
        await audit?.({
          action: 'creator.asset.previewed',
          recordId: assetId,
          payload: { asset_id: assetId, expires_in: result.expiresIn },
        });
        return { ...base, kind: 'asset', asset: result.asset, signed_url: result.signedUrl, expires_in: result.expiresIn };
      }
      const result = await data.createRecordingDownload(orgId, recordingId as string);
      await audit?.({
        action: 'creator.teleprompter.recording_downloaded',
        recordId: recordingId,
        payload: { recording_id: recordingId, expires_in: result.expiresIn },
      });
      return { ...base, kind: 'recording', recording: result.recording, signed_url: result.signedUrl, expires_in: result.expiresIn };
    }

    if (operation === 'recordings') {
      const limit = parseLimit(params.limit);
      const offset = parseOffset(params.offset);
      const recordings = await data.listRecordings(orgId, { limit, offset });
      return { ...base, recordings, limit, offset, count: recordings.length };
    }

    // providers
    const external = await data.listProviderReadiness(orgId);
    const providers = [
      ...external,
      {
        providerId: 'atlas-native',
        displayName: 'ATLAS Native',
        connectionState: nativeConfigured ? 'configured-unverified' : 'unconfigured',
        capability: null,
        estimatedCost: null,
        lastVerifiedAt: null,
      },
    ];
    return {
      ...base,
      providers,
      native: {
        renderer: 'atlas-native',
        billing_class: 'zero-cost',
        execution: 'self-hosted',
        configured: nativeConfigured,
      },
    };
  } catch (cause) {
    if (cause instanceof VideosApiError) throw cause;
    // Normalize data-layer errors (creatorError shape: { code, status }) so
    // the Edge Function has one error type to translate.
    if (cause && typeof cause === 'object' && typeof (cause as { code?: unknown }).code === 'string'
      && typeof (cause as { status?: unknown }).status === 'number') {
      const { code, status } = cause as { code: string; status: number };
      throw new VideosApiError(code, status, cause instanceof Error ? cause.message : code);
    }
    throw cause;
  }
}
