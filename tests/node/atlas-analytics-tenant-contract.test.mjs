import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const migration = new URL('../../supabase/migrations/20261218190000_atlas_analytics_tenant_integrity.sql', import.meta.url);
const runtimeSuite = new URL('../security/atlas-777-analytics-tenant-integrity.sql', import.meta.url);
const read = path => readFileSync(path, 'utf8').replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').toLowerCase();

test('analytics reference integrity is tenant scoped and validates existing rows', () => {
  const sql = read(migration);
  assert.match(sql, /alter table public\.analytics_metric_definitions add constraint analytics_metrics_org_id_id_key unique \(org_id, id\)/);
  for (const table of ['observations', 'alert_rules']) {
    assert.match(sql, new RegExp('alter table public\\.analytics_' + table + ' add constraint analytics_' + table + '_org_metric_fkey foreign key \\(org_id, metric_id\\) references public\\.analytics_metric_definitions \\(org_id, id\\) on delete cascade'));
  }
  assert.doesNotMatch(sql, /not valid|disable row level security|security definer|delete from |update public\./);
  assert.match(sql, /^\s*begin;/);
  assert.match(sql, /commit;\s*$/);
});

test('native analytics lab regression fails closed and leaves no fixture data', () => {
  const sql = read(runtimeSuite);
  assert.match(sql, /server_version_num/);
  assert.match(sql, /auth\.sessions/);
  assert.match(sql, /supabase_auth_admin/);
  assert.match(sql, /set local role authenticated/);
  assert.match(sql, /set local role anon/);
  assert.match(sql, /foreign_key_violation/);
  assert.match(sql, /insufficient_privilege/);
  assert.match(sql, /status = 'suspended'/);
  assert.match(sql, /analytics_observations_org_metric_fkey/);
  assert.match(sql, /analytics_alert_rules_org_metric_fkey/);
  assert.match(sql, /rollback;/);
  assert.doesNotMatch(sql, /create(?: or replace)? function public\.has_identity_permission|create(?: or replace)? function auth\.uid/);
});
