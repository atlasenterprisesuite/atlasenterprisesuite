import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const worker = readFileSync('supabase/functions/atlas-project-kickoff/index.ts', 'utf8');
const adapters = readFileSync('supabase/functions/_shared/atlas-kickoff-adapters.ts', 'utf8');
const admin = readFileSync('supabase/functions/atlas-kickoff-admin/index.ts', 'utf8');
const observability = readFileSync('supabase/functions/atlas-observability/index.ts', 'utf8');
const cloudApi = readFileSync('supabase/functions/_shared/atlas-cloud-api.ts', 'utf8');
const routes = readFileSync('apps/web/src/modules/cloud/AtlasCloudRoutes.tsx', 'utf8');
const config = readFileSync('supabase/config.toml', 'utf8');

describe('ATLAS kick-off automation wiring', () => {
  it('routes the kick-off surface under /cloud/kickoff', () => {
    expect(routes).toContain('/cloud/kickoff');
    expect(routes).toContain('AtlasKickoffAutomation');
  });

  it('enqueues a kick-off run when a project is created', () => {
    // cloudProjectCreate lives in the shared Cloud API module (#1169 thin
    // wrapper): the wrapper delegates to it, and the enqueue lives there.
    expect(observability).toContain('cloudProjectCreate');
    expect(observability).toContain('../_shared/atlas-cloud-api.ts');
    expect(cloudApi).toContain('enqueueKickoffRun');
    expect(cloudApi).toContain('project_type');
    expect(cloudApi).toContain('kickoff');
  });

  it('keeps project creation working when the kick-off enqueue fails', () => {
    expect(cloudApi).toContain('kickoff_enqueue_failed');
  });

  it('authenticates the worker with the internal trigger token or a session JWT', () => {
    expect(worker).toContain('x-atlas-kickoff-trigger');
    expect(adapters).toContain('validate_atlas_kickoff_trigger');
    expect(worker).toContain('validateInternalTrigger');
    expect(worker).toContain('processKickoffRun');
    expect(worker).toContain('sweepDueKickoffRuns');
    expect(worker).toContain("'sweep'");
    expect(worker).toContain("'run'");
  });

  it('keeps the worker free of any Google Drive implementation', () => {
    expect(worker).not.toContain('drive.files');
    expect(worker).not.toContain('googleapis');
    expect(worker).not.toContain('files.copy');
  });

  it('exposes the governed admin operations behind kickoff permissions', () => {
    for (const operation of [
      'list_sets',
      'create_set',
      'update_set',
      'list_templates',
      'create_template',
      'delete_template',
      'list_runs',
      'get_run',
      'retry_run'
    ]) expect(admin).toContain(operation);
    expect(admin).toContain('kickoff.manage');
    expect(admin).toContain('kickoff.read');
    expect(admin).toContain('template_limit_exceeded');
    expect(admin).toContain('drive_destination_not_implemented');
  });

  it('declares the new functions in supabase/config.toml', () => {
    expect(config).toContain('[functions.atlas-project-kickoff]');
    expect(config).toContain('[functions.atlas-kickoff-admin]');
  });

  it('runs the worker without JWT verification (internal token) and the admin with it', () => {
    const workerSection = config.slice(config.indexOf('[functions.atlas-project-kickoff]'));
    expect(workerSection).toMatch(/verify_jwt = false/);
    const adminSection = config.slice(config.indexOf('[functions.atlas-kickoff-admin]'));
    expect(adminSection).toMatch(/verify_jwt = true/);
  });
});
