import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ddl = readFileSync('supabase/schema/atlas_enterprise_credit_ledger.sql', 'utf8');
const lifecycle = readFileSync('tests/pg/enterprise-credit-ledger.test.sql', 'utf8');
const fixtures = readFileSync('tests/pg/enterprise-credit-fixtures.sql', 'utf8');
const delimiter = '$'.repeat(2);

describe('Enterprise PG17 staged SQL source contracts', () => {
  it('does not truncate PL/pgSQL dollar-quote delimiters', () => {
    for (const file of [ddl, lifecycle]) {
      const lines = file.split('\n').map(line => line.trim());
      expect(lines).not.toContain('do $');
      expect(lines).not.toContain('$;');
      expect(lines.filter(line => line === delimiter || line === delimiter + ';').length).toBeGreaterThan(0);
    }
    expect(ddl).toContain('do ' + delimiter);
    expect(lifecycle).toContain('do ' + delimiter);
  });
  it('requires PG17 server-only FOR SHARE privileges without new public grants', () => {
    expect(ddl).toContain('P0_ENTERPRISE_CANONICAL_ROW_LOCK_GRANT_REQUIRED');
    expect(fixtures).toContain('grant update(status) on public.organization_members to service_role;');
    expect(fixtures).toContain('grant update(id) on public.execution_tasks to service_role;');
    expect(fixtures).toContain('grant update(verified) on public.execution_evidence to service_role;');
    expect(ddl).not.toMatch(/grant update.*to authenticated/i);
    expect(ddl).not.toMatch(/grant update.*to anon/i);
  });
  it('retains fail-closed event audit and concurrency guards', () => {
    expect(ddl).toContain('atlas_enterprise_credit_events_immutable');
    expect(ddl).toContain('for update;');
    expect(ddl).toContain('for share');
    expect(lifecycle).toContain('revocation cleanup balance P0');
  });
});
