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

  // PR #1169 (GitHub Advanced Security, discussion r4832551068): scope
  // stuffing and lifecycle tampering through direct PostgREST.
  it('gates INSERT scopes on the permissions the caller actually holds', () => {
    const insert = migration.slice(
      migration.indexOf('create policy atlas_api_keys_insert'),
      migration.indexOf('drop policy if exists atlas_api_keys_update')
    );
    expect(insert).toContain("has_identity_permission(org_id, 'api_keys.manage')");
    // cloud.observability.read requires observability.read AND incidents.read.
    expect(insert).toContain("'cloud.observability.read' = any (scopes)");
    expect(insert).toContain("has_identity_permission(org_id, 'observability.read')");
    expect(insert).toContain("has_identity_permission(org_id, 'incidents.read')");
    // The resource/project/domain scopes require projects.read.
    expect(insert).toContain("'cloud.resources.read', 'cloud.project.read', 'cloud.domain.verify'");
    expect(insert).toContain("has_identity_permission(org_id, 'projects.read')");
  });

  it('narrows direct PostgREST updates to revoking a key (revoked_at only)', () => {
    expect(migration).toContain('grant update (revoked_at) on public.atlas_api_keys to authenticated');
    expect(migration).not.toContain('grant select, insert, update on public.atlas_api_keys to authenticated');
    expect(migration).toContain('revoke update on public.atlas_api_keys from authenticated');
  });

  it('enforces old-vs-new transition rules in a trigger, because RLS policies have no OLD/NEW', () => {
    expect(migration).toContain('create or replace function public.guard_atlas_api_key_change()');
    expect(migration).toContain('before update on public.atlas_api_keys');
    expect(migration).toContain('atlas_api_keys_guard');
    // Scopes may change only if the caller holds the mapped permissions.
    expect(migration).toContain('old.scopes is distinct from new.scopes');
    expect(migration).toContain("has_identity_permission(new.org_id, 'observability.read')");
    expect(migration).toContain("has_identity_permission(new.org_id, 'projects.read')");
    // Revocation is one-way: revoked_at may only go NULL -> non-NULL.
    expect(migration).toContain('old.revoked_at is not null');
    expect(migration).toContain('API keys cannot be un-revoked');
    // Expiry may only stay the same or move earlier; removing it or pushing
    // it out is an extension and is rejected.
    expect(migration).toContain('old.expires_at is not null');
    expect(migration).toContain('API key expiry cannot be extended');
  });

  it('keeps revocation available to any api_keys.manage holder (trigger gates scope changes, not revokes)', () => {
    const update = migration.slice(
      migration.indexOf('create policy atlas_api_keys_update'),
      migration.indexOf('-- Old-vs-new transition rules')
    );
    expect(update).toContain("has_identity_permission(org_id, 'api_keys.manage')");
    // The UPDATE policy itself must not gate on the key's existing scopes:
    // a revoke leaves scopes unchanged, and WITH CHECK cannot tell a revoke
    // from a scope change, so scope gating there would block revocation.
    expect(update).not.toContain('observability.read');
    expect(update).not.toContain('incidents.read');
  });
});
