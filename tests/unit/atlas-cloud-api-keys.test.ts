import { describe, expect, it } from 'vitest';
import {
  ATLAS_API_KEY_PREFIX,
  ATLAS_API_KEY_READER_ROLE,
  ATLAS_API_KEY_SCOPES,
  ATLAS_API_KEY_SCOPE_PERMISSIONS,
  apiKeyHasPermission,
  apiKeyHasScope,
  generateApiKey,
  hashApiKey,
  mintApiKeyRoleJwt,
  parseApiKeyPrefix,
  publicKeySummary,
  requiredPermissionsForScopes,
  timingSafeEqual,
  verifyApiKeyRecord,
  type AtlasApiKeyRecord
} from '../../supabase/functions/_shared/atlas-api-keys';

const PEPPER = 'test-pepper-only';
const ORG_ID = 'c0a1e11f-5a1f-405a-9da2-01336fd18221';

async function testRecord(overrides: Partial<AtlasApiKeyRecord> = {}): Promise<{ record: AtlasApiKeyRecord; secret: string }> {
  const { secret, prefix, lastFour } = generateApiKey();
  const record: AtlasApiKeyRecord = {
    id: '00000000-0000-4000-8000-000000000001',
    org_id: ORG_ID,
    key_prefix: prefix,
    key_hash: await hashApiKey(secret, PEPPER),
    key_last_four: lastFour,
    scopes: ['cloud.resources.read', 'cloud.observability.read'],
    name: 'Test key',
    expires_at: null,
    revoked_at: null,
    last_used_at: null,
    created_by: '00000000-0000-4000-8000-000000000002',
    created_at: '2026-12-07T00:00:00.000Z',
    ...overrides
  };
  return { record, secret };
}

describe('ATLAS Cloud API keys', () => {
  it('generates secrets as atk_live_ + 8-char lookup prefix + 32 base62 chars', () => {
    const first = generateApiKey();
    const second = generateApiKey();
    expect(first.secret).toMatch(/^atk_live_[A-Za-z0-9]{40}$/);
    expect(first.prefix).toBe(first.secret.slice(0, ATLAS_API_KEY_PREFIX.length + 8));
    expect(first.prefix).toMatch(/^atk_live_[A-Za-z0-9]{8}$/);
    expect(first.lastFour).toBe(first.secret.slice(-4));
    expect(second.secret).not.toBe(first.secret);
    expect(second.prefix).not.toBe(first.prefix);
  });

  it('parses the lookup prefix from a well-formed secret and rejects malformed values', () => {
    const { secret, prefix } = generateApiKey();
    expect(parseApiKeyPrefix(secret)).toBe(prefix);
    expect(parseApiKeyPrefix('atk_live_short')).toBeNull();
    expect(parseApiKeyPrefix('sk-proj-not-an-atlas-key')).toBeNull();
    expect(parseApiKeyPrefix('')).toBeNull();
  });

  it('hashes with HMAC-SHA-256 and the server pepper (deterministic, pepper-sensitive)', async () => {
    const { secret } = generateApiKey();
    const first = await hashApiKey(secret, PEPPER);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashApiKey(secret, PEPPER)).toBe(first);
    expect(await hashApiKey(secret, 'another-pepper')).not.toBe(first);
    expect(await hashApiKey('atk_live_differentsecretvalue00000000000000', PEPPER)).not.toBe(first);
  });

  it('compares hashes in constant time without throwing on odd or mismatched lengths', () => {
    expect(timingSafeEqual('abc', 'abc')).toBe(true);
    expect(timingSafeEqual('abc', 'abd')).toBe(false);
    expect(timingSafeEqual('a', 'abc')).toBe(false);
    expect(timingSafeEqual('abc', 'a')).toBe(false);
    expect(timingSafeEqual('', '')).toBe(true);
  });

  it('verifies a correct secret against the stored hash', async () => {
    const { record, secret } = await testRecord();
    expect(await verifyApiKeyRecord(record, secret, PEPPER)).toEqual({ ok: true });
  });

  it('rejects a wrong secret without revealing which check failed first', async () => {
    const { record } = await testRecord();
    expect(await verifyApiKeyRecord(record, 'atk_live_00000000000000000000000000000000000000', PEPPER))
      .toEqual({ ok: false, reason: 'invalid' });
  });

  it('rejects revoked and expired keys even with the correct secret', async () => {
    const revoked = await testRecord({ revoked_at: '2026-12-06T00:00:00.000Z' });
    expect(await verifyApiKeyRecord(revoked.record, revoked.secret, PEPPER))
      .toEqual({ ok: false, reason: 'revoked' });
    const expired = await testRecord({ expires_at: '2026-12-01T00:00:00.000Z' });
    expect(await verifyApiKeyRecord(expired.record, expired.secret, PEPPER, new Date('2026-12-07T00:00:00.000Z')))
      .toEqual({ ok: false, reason: 'expired' });
    const notExpired = await testRecord({ expires_at: '2027-01-01T00:00:00.000Z' });
    expect(await verifyApiKeyRecord(notExpired.record, notExpired.secret, PEPPER, new Date('2026-12-07T00:00:00.000Z')))
      .toEqual({ ok: true });
  });

  it('maps key scopes to the existing permission codes and never grants write', () => {
    expect(ATLAS_API_KEY_SCOPES).toEqual([
      'cloud.resources.read',
      'cloud.observability.read',
      'cloud.project.read',
      'cloud.domain.verify',
      'videos.read'
    ]);
    expect(ATLAS_API_KEY_SCOPE_PERMISSIONS['cloud.observability.read']).toEqual(['observability.read', 'incidents.read']);
    // videos.read maps to no additional identity permission: the underlying
    // data permission is creator.read, which every active organization member
    // holds (packages/creator/permissions.ts), so api_keys.manage — already
    // required by the INSERT policy for any key — is the effective creation
    // gate. A key can only read what its creator could read.
    expect(ATLAS_API_KEY_SCOPE_PERMISSIONS['videos.read']).toEqual([]);
    expect(requiredPermissionsForScopes(['videos.read'])).toEqual([]);
    const scopes = ['cloud.resources.read', 'cloud.observability.read'];
    const key = { scopes } as AtlasApiKeyRecord;
    expect(apiKeyHasScope(key, 'cloud.resources.read')).toBe(true);
    expect(apiKeyHasScope(key, 'cloud.project.read')).toBe(false);
    expect(apiKeyHasPermission(key, 'projects.read')).toBe(true);
    expect(apiKeyHasPermission(key, 'observability.read')).toBe(true);
    expect(apiKeyHasPermission(key, 'incidents.read')).toBe(true);
    expect(apiKeyHasPermission(key, 'projects.write')).toBe(false);
    expect(apiKeyHasPermission(key, 'audit.read')).toBe(false);
  });

  it('lists the permissions a caller must hold to request a set of scopes (PR #1169)', () => {
    // cloud.observability.read needs both observability.read and incidents.read.
    expect(requiredPermissionsForScopes(['cloud.observability.read']).sort()).toEqual([
      'incidents.read',
      'observability.read'
    ]);
    // The resource/project/domain scopes all map to projects.read, deduplicated.
    expect(requiredPermissionsForScopes([
      'cloud.resources.read',
      'cloud.project.read',
      'cloud.domain.verify'
    ])).toEqual(['projects.read']);
    expect(requiredPermissionsForScopes([
      'cloud.resources.read',
      'cloud.observability.read'
    ]).sort()).toEqual(['incidents.read', 'observability.read', 'projects.read']);
    expect(requiredPermissionsForScopes([])).toEqual([]);
    expect(requiredPermissionsForScopes(['not.a.scope'])).toEqual([]);
  });

  it('publishes summaries without the secret or the hash, with a derived status', async () => {
    const { record } = await testRecord();
    const summary = publicKeySummary(record);
    expect(summary.status).toBe('active');
    expect(summary.key_prefix).toBe(record.key_prefix);
    expect(summary.key_last_four).toBe(record.key_last_four);
    expect(summary.scopes).toEqual(record.scopes);
    expect(summary).not.toHaveProperty('key_hash');
    expect(summary).not.toHaveProperty('secret');
    expect(JSON.stringify(summary)).not.toContain(record.key_hash);
    expect(publicKeySummary({ ...record, revoked_at: '2026-12-06T00:00:00.000Z' }).status).toBe('revoked');
    expect(publicKeySummary({ ...record, expires_at: '2026-12-01T00:00:00.000Z' }).status).toBe('expired');
  });

  it('mints a short-lived HS256 JWT for the least-privilege PostgREST reader role', async () => {
    const jwtSecret = 'test-jwt-secret-only';
    const nowSeconds = 1796000000;
    const token = await mintApiKeyRoleJwt({ jwtSecret, orgId: ORG_ID, nowSeconds, expiresInSeconds: 60 });
    const [headerPart, payloadPart, signaturePart] = token.split('.');
    expect(token.split('.')).toHaveLength(3);
    expect(JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8'))).toEqual({ alg: 'HS256', typ: 'JWT' });
    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
    expect(payload.role).toBe(ATLAS_API_KEY_READER_ROLE);
    expect(payload.org_id).toBe(ORG_ID);
    expect(payload.aud).toBe('authenticated');
    expect(payload.iat).toBe(nowSeconds);
    expect(payload.exp).toBe(nowSeconds + 60);
    // The signature must verify with the same secret (HMAC-SHA-256 over header.payload).
    const key = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(jwtSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
    );
    const expected = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${headerPart}.${payloadPart}`));
    const expectedB64 = Buffer.from(new Uint8Array(expected)).toString('base64url');
    expect(signaturePart).toBe(expectedB64);
  });
});
