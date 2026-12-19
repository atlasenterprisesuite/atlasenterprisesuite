// ATLAS Videos — Supabase Edge Function (REST, read-only v1).
//
// GET /functions/v1/atlas-videos?api=<operation>&...
// Operations: productions, production, assets, asset-preview, recordings, providers.
// Auth: ATLAS API key (Bearer atk_live_...) with the videos.read scope — same
// pattern as atlas-cloud-mcp (prefix lookup, HMAC-SHA-256 + pepper,
// constant-time compare, revoked/expired/scope checks, 60/min per prefix).
// Business reads reuse repository.ts + recordings.ts (service role inside,
// always filtered by organization_id). No least-privilege role JWT: creator
// tables grant only to `authenticated`, there is no atlas_api_key_reader role
// for them, and signed URLs need service role. The org filter is the
// isolation boundary, same as atlas-creator itself.
//
// Deploy note: needs verify_jwt=false in supabase/config.toml (the Bearer
// token is an API key, not a Supabase JWT). The pepper comes from env
// ATLAS_API_KEY_PEPPER or Vault `atlas_api_key_pepper`.
import { createClient } from 'npm:@supabase/supabase-js@2.95.0';
import { U, fail, headers, json } from '../_shared/atlas-cloud-api.ts';
import {
  apiKeyHasScope,
  parseApiKeyPrefix,
  verifyApiKeyRecord,
  type AtlasApiKeyRecord
} from '../_shared/atlas-api-keys.ts';
import { getServerSecret } from '../_shared/server-secret-store.ts';
import {
  executeVideosOperation,
  VIDEOS_API_SCOPE,
  VIDEOS_OPERATIONS,
  type VideosAuditEvent,
  type VideosDataPort
} from '../_shared/atlas-videos-api.ts';
import {
  createAssetPreview,
  getProduction,
  listAssets,
  listGenerationJobs,
  listProductions,
  listProviderReadiness,
  writeCreatorAudit
} from '../atlas-creator/_shared/repository.ts';
import {
  createCreatorRecordingDownload,
  listCreatorRecordings
} from '../atlas-creator/_shared/recordings.ts';
import type { CreatorContext } from '../atlas-creator/_shared/context.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || U;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const RATE_LIMIT_PER_MINUTE = 60;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;

const rateLimits = new Map<string, number[]>();

function checkRateLimit(prefix: string): boolean {
  const now = Date.now();
  const hits = (rateLimits.get(prefix) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (hits.length >= RATE_LIMIT_PER_MINUTE) return false;
  hits.push(now);
  rateLimits.set(prefix, hits);
  return true;
}

async function getPepper(): Promise<string> {
  const fromEnv = (Deno.env.get('ATLAS_API_KEY_PEPPER') || '').trim();
  if (fromEnv) return fromEnv;
  if (!SERVICE_ROLE_KEY) throw fail('api_key_pepper_unavailable', 500);
  const fromVault = await getServerSecret({
    supabaseUrl: SUPABASE_URL,
    serviceRoleKey: SERVICE_ROLE_KEY,
    name: 'atlas_api_key_pepper'
  });
  if (!fromVault) throw fail('api_key_pepper_unavailable', 500);
  return fromVault;
}

// Single privileged operation: fetch one key row by its public prefix.
// Service_role never touches business tables except through repository.ts /
// recordings.ts, which filter every query by organization_id.
async function lookupKeyByPrefix(prefix: string): Promise<AtlasApiKeyRecord | null> {
  if (!SERVICE_ROLE_KEY) throw fail('key_lookup_unavailable', 502);
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/atlas_api_keys?select=*&key_prefix=eq.${encodeURIComponent(prefix)}&limit=1`,
    {
      headers: {
        apikey: SERVICE_ROLE_KEY,
        authorization: `Bearer ${SERVICE_ROLE_KEY}`,
        'content-type': 'application/json'
      },
      cache: 'no-store'
    }
  );
  if (!response.ok) throw fail('key_lookup_unavailable', 502);
  const rows = (await response.json().catch(() => null)) as unknown;
  return Array.isArray(rows) && rows[0] ? (rows[0] as AtlasApiKeyRecord) : null;
}

function dataPort(record: AtlasApiKeyRecord): VideosDataPort {
  const orgId = record.org_id;
  // createCreatorRecordingDownload takes a CreatorContext; it only reads
  // ctx.orgId. The client is a real service-role client so the context is
  // valid if the function ever uses ctx.sb.
  const recordingContext: CreatorContext = {
    sb: createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    }),
    userId: record.created_by ?? '',
    orgId,
    role: 'api-key',
    permissions: ['creator.read']
  };
  return {
    listProductions: (org, options) => listProductions(org, options),
    getProduction: (org, productionId) => getProduction(org, productionId),
    listGenerationJobs: (org, productionId) => listGenerationJobs(org, productionId),
    listAssets: (org, productionId, mediaType) => listAssets(org, productionId, mediaType),
    createAssetPreview: (org, assetId) => createAssetPreview(org, assetId),
    listRecordings: (org, options) => listCreatorRecordings(org, options),
    createRecordingDownload: (org, recordingId) => createCreatorRecordingDownload(recordingContext, recordingId),
    listProviderReadiness: (org) => listProviderReadiness(org)
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: headers(req) });
  if (req.method !== 'GET') return json(req, { ok: false, error: 'method_not_allowed' }, 405);
  try {
    const url = new URL(req.url);
    const api = url.searchParams.get('api') || '';
    if (!(VIDEOS_OPERATIONS as readonly string[]).includes(api)) {
      return json(req, { ok: false, error: 'not_found' }, 404);
    }
    const raw = req.headers.get('authorization') || '';
    const secret = /^Bearer\s+(\S+)$/i.exec(raw)?.[1] ?? '';
    const prefix = parseApiKeyPrefix(secret);
    if (!prefix) throw fail('authentication_required', 401);
    if (!checkRateLimit(prefix)) throw fail('rate_limited', 429);
    const record = await lookupKeyByPrefix(prefix);
    if (!record) throw fail('authentication_required', 401);
    const pepper = await getPepper();
    const verified = await verifyApiKeyRecord(record, secret, pepper);
    if (!verified.ok) throw fail('authentication_required', 401);
    if (!apiKeyHasScope(record, VIDEOS_API_SCOPE)) throw fail('insufficient_scope', 403);

    const params: Record<string, unknown> = {};
    url.searchParams.forEach((value, key) => {
      if (key !== 'api') params[key] = value;
    });
    const nativeConfigured = Boolean(
      (Deno.env.get('ATLAS_NATIVE_COMPOSER_URL') || '').trim()
      && (Deno.env.get('ATLAS_NATIVE_COMPOSER_TOKEN') || '').trim()
    );
    // Audit is best-effort here: the actor is an API key, not a session user,
    // and record.created_by may be null; a failing audit insert must not turn
    // an authorized read into a 500. Failures are logged server-side. Live
    // verification must confirm audit rows land (see the implementation report).
    const audit = async (event: VideosAuditEvent) => {
      try {
        await writeCreatorAudit(record.org_id, record.created_by ?? '', event.action, event.recordId, event.payload);
      } catch (cause) {
        console.error('atlas-videos audit failed', event.action, cause);
      }
    };
    const result = await executeVideosOperation({
      operation: api as (typeof VIDEOS_OPERATIONS)[number],
      params,
      orgId: record.org_id,
      userId: record.created_by ?? '',
      data: dataPort(record),
      audit,
      nativeConfigured
    });
    return json(req, result, 200);
  } catch (error: any) {
    const code = String(error?.code || error?.message || 'internal_error');
    const status = Number(error?.status) || 500;
    return json(req, { ok: false, error: code }, status);
  }
});
