// Videos service for the ATLAS MCP hub (atlas.videos.*).
//
// The hub's atlas.videos.* tools are an HTTP client of the atlas-videos Edge
// Function (Option A): the orchestrator cannot import repository.ts (Deno-only
// module-scope env plus npm: supabase-js), and there is no least-privilege
// PostgREST role for creator tables, so the Edge Function — authenticated by
// ATLAS API key with the videos.read scope — is the only read path. Env:
// SUPABASE_URL + ATLAS_VIDEOS_API_KEY. Without them the tools fail closed
// ('ATLAS videos adapter is not configured'); they never return fake data.
// Every call is audited through the runtime persistence, and a response for
// another organization is rejected (organization_mismatch).
import { randomUUID } from 'node:crypto';
import type { AtlasMcpOperations } from '../../../../packages/atlas-mcp/src';
import type { AtlasActor } from '../../../../packages/governance/src';
import type { TenantScope } from '../../../../packages/core/src/index';
import type { AtlasRuntimePersistence } from '../../../../packages/ai-core/src';

type Env = Record<string, string | undefined>;

const PRODUCTION_STATUSES = ['draft', 'validating', 'blocked', 'ready', 'submitting', 'generating', 'completed', 'failed'] as const;

function clean(value: string | undefined): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${key} is required`);
  return value.trim();
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${key} is required`);
  return value.trim();
}

function parseLimit(args: Record<string, unknown>): number {
  const value = args.limit;
  if (value === undefined) return 50;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100) {
    throw new Error('limit must be an integer between 1 and 100');
  }
  return value;
}

function parseOffset(args: Record<string, unknown>): number {
  const value = args.offset;
  if (value === undefined) return 0;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error('offset must be an integer greater than or equal to 0');
  }
  return value;
}

export interface VideosServiceOptions {
  env?: Env;
  scope: TenantScope;
  fetchFn?: typeof fetch;
  persistence?: AtlasRuntimePersistence;
  audit?: (event: Record<string, unknown>) => void | Promise<void>;
}

export function createVideosService(options: VideosServiceOptions) {
  const env = options.env ?? process.env;
  const fetchFn = options.fetchFn ?? fetch;
  const scope = options.scope;
  const supabaseUrl = clean(env.SUPABASE_URL)?.replace(/\/+$/, '') ?? null;
  const apiKey = clean(env.ATLAS_VIDEOS_API_KEY);
  const configured = Boolean(supabaseUrl && apiKey);

  async function auditEvent(event: Record<string, unknown>) {
    if (options.audit) await options.audit(event);
    if (options.persistence) {
      await options.persistence.appendEvent({
        eventId: randomUUID(),
        taskId: String(event.correlationId || event.trace_id || randomUUID()),
        scope,
        type: String(event.type),
        actorId: String(event.actorId || ''),
        agentId: String(event.actorId || ''),
        providerId: (event.providerId as string | null) ?? null,
        outcome: event.outcome as 'success' | 'denied' | 'failed',
        correlationId: String(event.correlationId || event.trace_id || ''),
        payload: (event.payload as Record<string, unknown>) || {},
        createdAt: new Date().toISOString(),
      } as never);
    }
  }

  function requireConfigured(): void {
    if (!configured) throw new Error('ATLAS videos adapter is not configured');
  }

  async function call(
    toolType: string,
    operation: string,
    query: Record<string, string>,
    actor: AtlasActor,
  ): Promise<Record<string, unknown>> {
    requireConfigured();
    const correlationId = randomUUID();
    try {
      const url = new URL(`${supabaseUrl}/functions/v1/atlas-videos`);
      url.searchParams.set('api', operation);
      for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
      const response = await fetchFn(url.toString(), {
        method: 'GET',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        cache: 'no-store',
      });
      const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (!response.ok || !body || typeof body !== 'object') {
        throw new Error(`atlas-videos ${operation} failed: ${response.status}`);
      }
      if (body.organization_id !== scope.organizationId) throw new Error('organization_mismatch');
      const result = { ...body, trace_id: correlationId };
      await auditEvent({
        type: toolType,
        actorId: actor.actorId,
        outcome: 'success',
        correlationId,
        payload: {
          operation,
          ...(typeof body.kind === 'string' ? { kind: body.kind } : {}),
        },
      });
      return result;
    } catch (cause) {
      await auditEvent({
        type: toolType,
        actorId: actor.actorId,
        outcome: 'failed',
        correlationId,
        payload: {
          operation,
          error_code: cause instanceof Error ? cause.message : 'videos_call_failed',
        },
      });
      throw cause;
    }
  }

  async function listOperation(args: Record<string, unknown>, actor: AtlasActor) {
    const query: Record<string, string> = {
      limit: String(parseLimit(args)),
      offset: String(parseOffset(args)),
    };
    const status = optionalString(args, 'status');
    if (status !== undefined) {
      if (!(PRODUCTION_STATUSES as readonly string[]).includes(status)) throw new Error(`status must be one of ${PRODUCTION_STATUSES.join(', ')}`);
      query.status = status;
    }
    const productionId = optionalString(args, 'production_id');
    if (productionId) query.production_id = productionId;
    return call('atlas.videos.list', 'productions', query, actor);
  }

  async function readOperation(args: Record<string, unknown>, actor: AtlasActor) {
    return call('atlas.videos.read', 'production', { production_id: requiredString(args, 'production_id') }, actor);
  }

  async function assetsOperation(args: Record<string, unknown>, actor: AtlasActor) {
    const query: Record<string, string> = { media_type: 'video' };
    const productionId = optionalString(args, 'production_id');
    if (productionId) query.production_id = productionId;
    return call('atlas.videos.assets', 'assets', query, actor);
  }

  async function recordingsOperation(args: Record<string, unknown>, actor: AtlasActor) {
    return call('atlas.videos.recordings', 'recordings', {
      limit: String(parseLimit(args)),
      offset: String(parseOffset(args)),
    }, actor);
  }

  async function providersOperation(args: Record<string, unknown>, actor: AtlasActor) {
    return call('atlas.videos.providers', 'providers', {}, actor);
  }

  async function previewOperation(args: Record<string, unknown>, actor: AtlasActor) {
    const assetId = optionalString(args, 'asset_id');
    const recordingId = optionalString(args, 'recording_id');
    if (!assetId && !recordingId) throw new Error('asset_id or recording_id is required');
    if (assetId && recordingId) throw new Error('only one of asset_id and recording_id may be given');
    return call('atlas.videos.preview', 'asset-preview', assetId ? { asset_id: assetId } : { recording_id: recordingId as string }, actor);
  }

  const operations: AtlasMcpOperations = {
    videosList: (args, actor) => listOperation(args, actor),
    videosRead: (args, actor) => readOperation(args, actor),
    videosAssets: (args, actor) => assetsOperation(args, actor),
    videosRecordings: (args, actor) => recordingsOperation(args, actor),
    videosProviders: (args, actor) => providersOperation(args, actor),
    videosPreview: (args, actor) => previewOperation(args, actor),
  };

  return { operations };
}
