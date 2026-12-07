import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const migration = readFileSync('supabase/migrations/20261128090000_atlas_api_keys.sql', 'utf8');

describe('ATLAS Cloud API keys migration', () => {
  it('creates the atlas_api_keys table with read-only scopes, RLS and the least-privilege reader role', () => {
    expect(migration).toContain('create table if not exists public.atlas_api_keys');
    for (const column of ['org_id', 'key_prefix', 'key_hash', 'key_last_four', 'scopes', 'expires_at', 'revoked_at', 'last_used_at', 'created_by']) {
      expect(migration).toContain(column);
    }
    expect(migration).toContain('cloud.resources.read');
    expect(migration).toContain('cloud.observability.read');
    expect(migration).toContain('cloud.project.read');
    expect(migration).toContain('cloud.domain.verify');
    expect(migration).toContain('enable row level security');
    expect(migration).toContain('api_keys.read');
    expect(migration).toContain('api_keys.manage');
    expect(migration).toContain('has_identity_permission');
    // P0: business reads for API keys run as a least-privilege PostgREST role,
    // never as service_role.
    expect(migration).toContain('atlas_api_key_reader');
    expect(migration).toContain('create role atlas_api_key_reader');
    expect(migration).toContain('grant select on public.%I to atlas_api_key_reader');
    expect(migration).toContain("'projects'");
    expect(migration).toContain("'atlas_module_registry'");
    expect(migration).toContain('request.jwt.claims');
  });

  it('never stores the key secret in clear text', () => {
    expect(migration).not.toMatch(/^\s*secret\s+text/m);
    expect(migration).not.toContain('key_secret');
    expect(migration).toContain('key_hash');
  });
});
