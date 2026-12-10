// ATLAS Cloud API keys — pure logic (no imports; Web Crypto works in Deno and Node).
// A key secret is shown exactly once at creation and never stored: only its
// HMAC-SHA-256 (with a server pepper from Supabase Vault) is persisted.
//
// P0 (2026-12-07 re-creation): business reads for API keys run as the
// least-privilege PostgREST role `atlas_api_key_reader` (see the migration
// 20261128090000_atlas_api_keys.sql), via a short-lived HS256 JWT minted by
// mintApiKeyRoleJwt(). The Supabase service_role key is used ONLY for the
// single-row key lookup by prefix — never for business data.

export const ATLAS_API_KEY_PREFIX = 'atk_live_';
export const ATLAS_API_KEY_READER_ROLE = 'atlas_api_key_reader';

export const ATLAS_API_KEY_SCOPES = [
  'cloud.resources.read',
  'cloud.observability.read',
  'cloud.project.read',
  'cloud.domain.verify',
  'videos.read'
] as const;
export type AtlasApiKeyScope = (typeof ATLAS_API_KEY_SCOPES)[number];

// Plan §3.2: each key scope maps to the existing has_identity_permission codes.
export const ATLAS_API_KEY_SCOPE_PERMISSIONS: Record<AtlasApiKeyScope, string[]> = {
  'cloud.resources.read': ['projects.read'],
  'cloud.observability.read': ['observability.read', 'incidents.read'],
  'cloud.project.read': ['projects.read'],
  'cloud.domain.verify': ['projects.read'],
  // atlas.videos.*: no additional identity permission. The underlying data
  // permission is creator.read, which packages/creator/permissions.ts grants
  // to every active organization member, so api_keys.manage — already
  // required by the INSERT policy for any key — is the effective creation
  // gate. A key can only read what its creator could read. This is not the
  // PR #1169 hole: that hole let a key carry a scope its creator lacked;
  // here the creator holds creator.read by definition of active membership.
  'videos.read': []
};

// PR #1169: the permission codes a caller must hold to request these scopes.
// The INSERT RLS policy enforces the same mapping in the database; the
// atlas-api-keys Edge Function checks it up front so a denied scope fails
// fast with permission_denied instead of an opaque key_create_failed.
export function requiredPermissionsForScopes(scopes: string[]): string[] {
  const required = new Set<string>();
  for (const scope of scopes) {
    for (const code of (ATLAS_API_KEY_SCOPE_PERMISSIONS as Record<string, string[]>)[scope] ?? []) {
      required.add(code);
    }
  }
  return [...required];
}

export interface AtlasApiKeyRecord {
  id: string;
  org_id: string;
  key_prefix: string;
  key_hash: string;
  key_last_four: string;
  scopes: string[];
  name: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  created_by: string;
  created_at: string;
}

export interface AtlasApiKeyPublicSummary {
  id: string;
  org_id: string;
  key_prefix: string;
  key_last_four: string;
  scopes: string[];
  name: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
  status: 'active' | 'revoked' | 'expired';
}

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function randomBase62(length: number): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const byte of bytes) out += BASE62[byte % BASE62.length];
  return out;
}

export function generateApiKey(): { secret: string; prefix: string; lastFour: string } {
  const random = randomBase62(40);
  const secret = `${ATLAS_API_KEY_PREFIX}${random}`;
  return { secret, prefix: `${ATLAS_API_KEY_PREFIX}${random.slice(0, 8)}`, lastFour: secret.slice(-4) };
}

// Lookup prefix: `atk_live_` + the first 8 random chars (17 chars). Returns null
// for anything that is not a well-formed ATLAS key.
export function parseApiKeyPrefix(secret: string): string | null {
  if (typeof secret !== 'string') return null;
  const prefix = secret.slice(0, ATLAS_API_KEY_PREFIX.length + 8);
  return /^atk_live_[A-Za-z0-9]{8}$/.test(prefix) ? prefix : null;
}

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hashApiKey(secret: string, pepper: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(secret)));
}

// Constant-time comparison over UTF-8 bytes. Lengths differ -> false (hashes are
// fixed-length hex, so no information leaks in practice).
export function timingSafeEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  if (aBytes.length !== bBytes.length) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) diff |= aBytes[i] ^ bBytes[i];
  return diff === 0;
}

export type ApiKeyVerification =
  | { ok: true }
  | { ok: false; reason: 'invalid' | 'revoked' | 'expired' };

export async function verifyApiKeyRecord(
  record: AtlasApiKeyRecord,
  secret: string,
  pepper: string,
  now: Date = new Date()
): Promise<ApiKeyVerification> {
  if (record.revoked_at) return { ok: false, reason: 'revoked' };
  if (record.expires_at && new Date(record.expires_at).getTime() <= now.getTime()) {
    return { ok: false, reason: 'expired' };
  }
  const candidate = await hashApiKey(secret, pepper);
  return timingSafeEqual(candidate, record.key_hash) ? { ok: true } : { ok: false, reason: 'invalid' };
}

export function apiKeyHasScope(record: Pick<AtlasApiKeyRecord, 'scopes'>, scope: string): boolean {
  return Array.isArray(record.scopes) && record.scopes.includes(scope);
}

export function apiKeyHasPermission(record: Pick<AtlasApiKeyRecord, 'scopes'>, code: string): boolean {
  if (!Array.isArray(record.scopes)) return false;
  return record.scopes.some((scope) =>
    (ATLAS_API_KEY_SCOPE_PERMISSIONS as Record<string, string[]>)[scope]?.includes(code)
  );
}

export function publicKeySummary(
  record: AtlasApiKeyRecord,
  now: Date = new Date()
): AtlasApiKeyPublicSummary {
  let status: AtlasApiKeyPublicSummary['status'] = 'active';
  if (record.revoked_at) status = 'revoked';
  else if (record.expires_at && new Date(record.expires_at).getTime() <= now.getTime()) status = 'expired';
  return {
    id: record.id,
    org_id: record.org_id,
    key_prefix: record.key_prefix,
    key_last_four: record.key_last_four,
    scopes: [...record.scopes],
    name: record.name,
    expires_at: record.expires_at,
    revoked_at: record.revoked_at,
    last_used_at: record.last_used_at,
    created_at: record.created_at,
    status
  };
}

function base64UrlEncode(data: Uint8Array): string {
  let binary = '';
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Mint a short-lived HS256 JWT for PostgREST: the `role` claim selects the
// least-privilege Postgres role and the `org_id` claim is what the RLS policies
// on the business tables filter on. Signed with the Supabase JWT secret (from
// Vault, never the service_role key). No fallback to service_role: callers must
// fail closed when the secret is unavailable.
export async function mintApiKeyRoleJwt(input: {
  jwtSecret: string;
  orgId: string;
  role?: string;
  expiresInSeconds?: number;
  nowSeconds?: number;
}): Promise<string> {
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify({
    aud: 'authenticated',
    role: input.role ?? ATLAS_API_KEY_READER_ROLE,
    org_id: input.orgId,
    iat: nowSeconds,
    exp: nowSeconds + (input.expiresInSeconds ?? 60)
  })));
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(input.jwtSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const signature = base64UrlEncode(
    new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${payload}`)))
  );
  return `${header}.${payload}.${signature}`;
}
