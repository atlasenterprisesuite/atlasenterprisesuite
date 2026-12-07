// ATLAS Cloud API keys — management Edge Function (session-authenticated).
//
// Routes (behind ATLAS Identity; the caller JWT must carry api_keys.read for
// listing and api_keys.manage for create/revoke — seed those codes live):
//   GET  /keys            -> list key summaries (never the secret or the hash)
//   POST /keys            -> create a key; the secret is returned ONCE
//   POST /keys/:id/revoke -> set revoked_at (keys are revoked, never deleted)
//
// Business data is always read/written with the caller's session JWT, so
// RLS applies. The service_role key is used ONLY to read the pepper from
// Vault (never for business data). The pepper comes from env
// ATLAS_API_KEY_PEPPER or Vault `atlas_api_key_pepper`.
// UI default expiry is 90 days; expires_at may be omitted (no expiry).
import {
  K,
  U,
  context,
  fail,
  headers,
  json,
  requirePermission,
  uuid
} from '../_shared/atlas-cloud-api.ts';
import {
  ATLAS_API_KEY_SCOPES,
  generateApiKey,
  hashApiKey,
  publicKeySummary,
  requiredPermissionsForScopes,
  type AtlasApiKeyRecord
} from '../_shared/atlas-api-keys.ts';
import { getServerSecret } from '../_shared/server-secret-store.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || U;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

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

async function rest(ctx: any, path: string, init: RequestInit = {}) {
  const response = await fetch(`${SUPABASE_URL}${path}`, {
    ...init,
    headers: {
      apikey: K,
      authorization: ctx.auth,
      'content-type': 'application/json',
      ...(init.headers || {})
    },
    cache: 'no-store'
  });
  const data = await response.json().catch(() => null);
  return { response, data };
}

// Best-effort audit: a failed audit write must never fail the operation.
async function auditBestEffort(ctx: any, action: string, recordId: string, details: unknown) {
  try {
    await rest(ctx, '/rest/v1/audit_logs', {
      method: 'POST',
      headers: { prefer: 'return=minimal' },
      body: JSON.stringify({ table_name: 'atlas_api_keys', record_id: recordId, action, new_data: details })
    });
  } catch {
    // Audit is best-effort.
  }
}

function cleanScopes(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw fail('invalid_scopes', 422);
  const scopes = value.map((s) => String(s).trim());
  if (scopes.some((s) => !(ATLAS_API_KEY_SCOPES as readonly string[]).includes(s))) {
    throw fail('invalid_scopes', 422);
  }
  return [...new Set(scopes)];
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: headers(req) });
  try {
    const ctx = await context(req);
    const url = new URL(req.url);
    const suffix = url.pathname.split('atlas-api-keys')[1] || '';
    const parts = suffix.split('/').filter(Boolean);

    if (req.method === 'GET' && parts.length === 1 && parts[0] === 'keys') {
      await requirePermission(ctx, 'api_keys.read');
      const { response, data } = await rest(
        ctx,
        `/rest/v1/atlas_api_keys?select=id,org_id,key_prefix,key_last_four,scopes,name,expires_at,revoked_at,last_used_at,created_by,created_at&org_id=eq.${encodeURIComponent(ctx.orgId)}&order=created_at.desc&limit=200`
      );
      if (!response.ok) throw fail('key_list_unavailable', 502);
      const rows = Array.isArray(data) ? (data as AtlasApiKeyRecord[]) : [];
      return json(req, { ok: true, keys: rows.map((row) => publicKeySummary(row)) });
    }

    if (req.method === 'POST' && parts.length === 1 && parts[0] === 'keys') {
      await requirePermission(ctx, 'api_keys.manage');
      const body = await req.json().catch(() => { throw fail('invalid_json', 400) });
      const name = String(body?.name ?? '').trim();
      if (!name || name.length > 160) throw fail('invalid_name', 422);
      const scopes = cleanScopes(body?.scopes);
      // PR #1169: a key may only carry scopes the caller's own permissions
      // cover. The INSERT RLS policy enforces the same mapping; this check
      // fails fast with permission_denied instead of an opaque create error.
      for (const code of requiredPermissionsForScopes(scopes)) {
        await requirePermission(ctx, code);
      }
      const expiresAt = body?.expires_at ? String(body.expires_at).trim() : null;
      if (expiresAt && Number.isNaN(Date.parse(expiresAt))) throw fail('invalid_expires_at', 422);
      const { secret, prefix, lastFour } = generateApiKey();
      const keyHash = await hashApiKey(secret, await getPepper());
      const { response, data } = await rest(ctx, '/rest/v1/atlas_api_keys?select=id,org_id,key_prefix,key_last_four,scopes,name,expires_at,revoked_at,last_used_at,created_by,created_at', {
        method: 'POST',
        headers: { prefer: 'return=representation' },
        body: JSON.stringify({
          org_id: ctx.orgId,
          key_prefix: prefix,
          key_hash: keyHash,
          key_last_four: lastFour,
          scopes,
          name,
          expires_at: expiresAt,
          created_by: ctx.userId
        })
      });
      if (!response.ok) throw fail('key_create_failed', 422);
      const row = (Array.isArray(data) ? data[0] : data) as AtlasApiKeyRecord;
      if (!row?.id) throw fail('key_create_failed', 422);
      await auditBestEffort(ctx, 'api_key.created', row.id, { key_prefix: prefix, scopes, name });
      return json(req, { ok: true, key: { ...publicKeySummary(row), secret } }, 201);
    }

    if (req.method === 'POST' && parts.length === 3 && parts[0] === 'keys' && parts[2] === 'revoke') {
      await requirePermission(ctx, 'api_keys.manage');
      const id = parts[1];
      if (!uuid(id)) throw fail('invalid_key_id', 400);
      const now = new Date().toISOString();
      const { response, data } = await rest(ctx,
        `/rest/v1/atlas_api_keys?id=eq.${encodeURIComponent(id)}&org_id=eq.${encodeURIComponent(ctx.orgId)}&select=id,org_id,key_prefix,key_last_four,scopes,name,expires_at,revoked_at,last_used_at,created_by,created_at`,
        {
          method: 'PATCH',
          headers: { prefer: 'return=representation' },
          body: JSON.stringify({ revoked_at: now })
        }
      );
      if (!response.ok) throw fail('key_revoke_failed', 422);
      const row = (Array.isArray(data) ? data[0] : data) as AtlasApiKeyRecord | undefined;
      if (!row?.id) throw fail('key_not_found', 404);
      await auditBestEffort(ctx, 'api_key.revoked', row.id, { key_prefix: row.key_prefix });
      return json(req, { ok: true, key: publicKeySummary(row) });
    }

    return json(req, { ok: false, error: 'not_found' }, 404);
  } catch (error: any) {
    const code = String(error?.code || error?.message || 'internal_error');
    const status = Number(error?.status) || 500;
    return json(req, { ok: false, error: code }, status);
  }
});
