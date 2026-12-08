// ATLAS Cloud MCP — Supabase Edge Function (Streamable HTTP, official SDK).
//
// POST /mcp with `Authorization: Bearer atk_live_...`.
// 1. Lookup by prefix (service_role ONLY for this single-row lookup) ->
//    HMAC-SHA-256 with the server pepper -> constant-time compare ->
//    revoked / expired / scope checks.
// 2. Business reads run as the least-privilege PostgREST role
//    `atlas_api_key_reader` via a short-lived HS256 JWT minted from the
//    Supabase JWT secret (Vault `atlas_supabase_jwt_secret` or env
//    SUPABASE_JWT_SECRET). The JWT carries the org_id claim; RLS policies
//    on the business tables filter on it, and the handlers additionally
//    filter by org_id=eq. There is NO fallback to service_role for business
//    data: if the JWT secret is unavailable the request fails closed (500).
// 3. Transport is the official @modelcontextprotocol/sdk
//    (WebStandardStreamableHTTPServerTransport, stateless v1 — no session id).
//    Only the 4 read-only tools exist; cloud-project-create is excluded.
//
// Deploy note: this function needs verify_jwt=false in supabase/config.toml
// (the Bearer token is an API key, not a Supabase JWT). The pepper comes
// from env ATLAS_API_KEY_PEPPER or Vault `atlas_api_key_pepper`.
import { WebStandardStreamableHTTPServerTransport } from 'npm:@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { createAtlasCloudMcpServer } from '../_shared/atlas-cloud-mcp-server.ts';
import {
  U,
  apiKeyContext,
  cloudDomainVerify,
  cloudProject,
  cloudResources,
  fail,
  headers,
  json,
  summary
} from '../_shared/atlas-cloud-api.ts';
import {
  mintApiKeyRoleJwt,
  parseApiKeyPrefix,
  verifyApiKeyRecord,
  type AtlasApiKeyRecord
} from '../_shared/atlas-api-keys.ts';
import { getServerSecret } from '../_shared/server-secret-store.ts';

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

async function getJwtSecret(): Promise<string> {
  const fromEnv = (Deno.env.get('SUPABASE_JWT_SECRET') || '').trim();
  if (fromEnv) return fromEnv;
  if (!SERVICE_ROLE_KEY) throw fail('api_key_role_unavailable', 500);
  const fromVault = await getServerSecret({
    supabaseUrl: SUPABASE_URL,
    serviceRoleKey: SERVICE_ROLE_KEY,
    name: 'atlas_supabase_jwt_secret'
  });
  if (!fromVault) throw fail('api_key_role_unavailable', 500);
  return fromVault;
}

// Single privileged operation: fetch one key row by its public prefix.
// Service_role never touches business tables in this function.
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

async function executeTool(ctx: any, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === 'atlas.cloud.resources') return cloudResources(ctx);
  if (name === 'atlas.cloud.observability') return { ok: true, observability: await summary(ctx) };
  if (name === 'atlas.cloud.project') return cloudProject(ctx, String(args.projectId));
  if (name === 'atlas.cloud.domain_verify') {
    const url = new URL(
      `https://internal/?hostname=${encodeURIComponent(String(args.hostname))}&expected=${encodeURIComponent(String(args.expected))}`
    );
    return cloudDomainVerify(ctx, url);
  }
  throw fail('tool_not_found', 404);
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: headers(req) });
  if (req.method !== 'POST') return json(req, { ok: false, error: 'method_not_allowed' }, 405);
  try {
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
    // Least-privilege auth for every business read below.
    const jwtSecret = await getJwtSecret();
    const roleJwt = await mintApiKeyRoleJwt({ jwtSecret, orgId: record.org_id });
    const ctx = apiKeyContext({
      orgId: record.org_id,
      keyId: record.id,
      scopes: record.scopes,
      auth: `Bearer ${roleJwt}`
    });
    const server = createAtlasCloudMcpServer({
      scopes: record.scopes,
      execute: (name, args) => executeTool(ctx, name, args)
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    return await transport.handleRequest(req);
  } catch (error: any) {
    const code = String(error?.code || error?.message || 'internal_error');
    const status = Number(error?.status) || 500;
    return json(req, { ok: false, error: code }, status);
  }
});
