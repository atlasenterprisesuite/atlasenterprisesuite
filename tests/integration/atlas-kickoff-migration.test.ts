import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(
  'supabase/migrations/20261207191500_atlas_kickoff_automation.sql',
  'utf8'
);

describe('ATLAS kick-off automation migration', () => {
  it('creates the four kick-off tables defensively', () => {
    for (const table of [
      'atlas_kickoff_template_sets',
      'atlas_kickoff_templates',
      'atlas_kickoff_runs',
      'atlas_kickoff_run_items'
    ]) {
      expect(migration).toContain(`create table if not exists public.${table}`);
      expect(migration).toContain(`alter table public.${table} enable row level security`);
    }
  });

  it('enforces one run per project and type through the idempotency key', () => {
    expect(migration).toContain('idempotency_key');
    expect(migration).toContain('unique (idempotency_key)');
    expect(migration).toContain('unique (run_id, template_id)');
  });

  it('seeds the kick-off permissions for owner and admin', () => {
    expect(migration).toContain("'kickoff.manage'");
    expect(migration).toContain("'kickoff.read'");
    expect(migration).toContain("('owner', 'kickoff.manage')");
    expect(migration).toContain("('admin', 'kickoff.manage')");
  });

  it('scopes every policy to the organization through has_identity_permission', () => {
    expect(migration).toContain("has_identity_permission(org_id, 'kickoff.read')");
    expect(migration).toContain("has_identity_permission(org_id, 'kickoff.manage')");
    expect(migration).toContain("has_identity_permission(org_id, 'projects.write')");
  });

  it('adds project_type to projects defensively and documents the live check', () => {
    expect(migration).toContain('add column project_type');
    expect(migration).toContain('information_schema.columns');
    expect(migration).toContain('PENDING LIVE VERIFICATION');
    expect(migration).toContain('projects');
  });

  it('creates the internal trigger secret and its validator', () => {
    expect(migration).toContain('atlas_kickoff_trigger_v1');
    expect(migration).toContain('validate_atlas_kickoff_trigger');
    expect(migration).toContain('vault.create_secret');
  });

  it('schedules the one-minute sweeper for the worker', () => {
    expect(migration).toContain('atlas-kickoff-sweeper-v1');
    expect(migration).toContain("'* * * * *'");
    expect(migration).toContain('/functions/v1/atlas-project-kickoff');
    expect(migration).toContain("'operation','sweep'");
  });

  it('contains no Google Drive implementation in phase 1', () => {
    expect(migration).not.toContain('files.copy');
    expect(migration).not.toContain('googleapis');
    expect(migration).not.toContain('drive.files');
    expect(migration).not.toContain('oauth');
  });

  it('keeps the worker as the only writer of run items', () => {
    expect(migration).toContain('grant select on public.atlas_kickoff_run_items to authenticated');
    expect(migration).not.toContain('grant insert on public.atlas_kickoff_run_items to authenticated');
    expect(migration).not.toContain('grant update on public.atlas_kickoff_run_items to authenticated');
  });
});
