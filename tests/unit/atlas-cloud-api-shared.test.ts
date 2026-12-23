import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { cloudOpenApi } from '../../supabase/functions/_shared/atlas-cloud-api';

const observabilityIndex = readFileSync('supabase/functions/atlas-observability/index.ts', 'utf8');
const controlIndex = readFileSync('supabase/functions/atlas-cloud-control/index.ts', 'utf8');
const shared = readFileSync('supabase/functions/_shared/atlas-cloud-api.ts', 'utf8');

describe('ATLAS Cloud shared API module', () => {
  it('keeps the 5-operation OpenAPI contract (version 2)', () => {
    const contract = cloudOpenApi();
    expect(contract.openapi).toBe('3.1.0');
    expect(contract.info.version).toBe('2');
    expect(Object.keys(contract.paths)).toEqual([
      '/?api=cloud-resources',
      '/?api=cloud-project&id={projectId}',
      '/?api=cloud-observability',
      '/?api=cloud-domain-verify&hostname={hostname}&expected={txtValue}',
      '/?api=cloud-project-create'
    ]);
  });

  it('extracts the handlers into _shared without duplicating them in the wrapper', () => {
    expect(observabilityIndex).toContain("from '../_shared/atlas-cloud-api.ts'");
    expect(observabilityIndex).not.toContain('async function cloudResources');
    expect(observabilityIndex).not.toContain('async function cloudProject');
    expect(observabilityIndex).not.toContain('async function summary');
    expect(observabilityIndex).not.toContain('async function cloudDomainVerify');
    expect(shared).toContain('async function cloudResources');
    expect(shared).toContain('async function cloudProject');
    expect(shared).toContain('async function summary');
    expect(shared).toContain('async function cloudDomainVerify');
    expect(shared).toContain("requirePermission(ctx,'projects.read')");
    expect(shared).toContain("requirePermission(ctx,'projects.write')");
    expect(shared).toContain('org_id=eq.');
    expect(shared).toContain('duplicated_registry_created:false');
  });

  it('marks atlas-cloud-control as deprecated without deleting it', () => {
    expect(controlIndex).toContain('DEPRECATED');
    expect(controlIndex).toContain('const VERSION = 1;');
  });
});
