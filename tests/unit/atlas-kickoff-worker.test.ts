import { describe, expect, it } from 'vitest';
import {
  processKickoffRun,
  retryKickoffRun,
  sweepDueKickoffRuns,
  type KickoffRunRow,
  type KickoffRunItemRow,
  type KickoffStore,
  type KickoffStoragePort,
  type KickoffTemplateSet
} from '../../supabase/functions/_shared/atlas-kickoff-worker.ts';

const NOW = new Date('2026-12-07T19:00:00.000Z');

function makeSet(overrides: Partial<KickoffTemplateSet> = {}): KickoffTemplateSet {
  return {
    id: 'set-1',
    org_id: 'org-1',
    name: 'Default',
    project_type: 'general',
    is_default: true,
    is_active: true,
    destination: 'atlas_storage',
    version: 1,
    ...overrides
  };
}

type TemplateRow = {
  id: string;
  set_id: string;
  org_id: string;
  source: 'atlas_storage' | 'drive';
  storage_path: string | null;
  drive_file_id: string | null;
  target_subfolder: string | null;
  target_name: string;
  sort_order: number;
  version: number;
};

class FakeStore implements KickoffStore {
  runs = new Map<string, KickoffRunRow>();
  sets = new Map<string, KickoffTemplateSet>();
  templates = new Map<string, TemplateRow>();
  items = new Map<string, KickoffRunItemRow>();
  audits: Array<{ action: string; runId: string; data: Record<string, unknown> }> = [];
  private itemSeq = 0;

  addRun(run: KickoffRunRow) {
    this.runs.set(run.id, { ...run });
    return run;
  }

  async getRun(runId: string) {
    return this.runs.get(runId) ?? null;
  }

  async getSet(setId: string) {
    return this.sets.get(setId) ?? null;
  }

  async resolveSet(orgId: string, projectType: string) {
    const candidates = [...this.sets.values()].filter((s) => s.org_id === orgId && s.is_active);
    const byType = candidates.filter((s) => s.is_default && s.project_type === projectType);
    if (byType.length) return byType.sort((a, b) => b.version - a.version)[0];
    const general = candidates.filter((s) => s.is_default && s.project_type === 'general');
    if (general.length) return general.sort((a, b) => b.version - a.version)[0];
    return null;
  }

  async listTemplates(setId: string, version: number) {
    return [...this.templates.values()]
      .filter((t) => t.set_id === setId && t.version === version)
      .sort((a, b) => a.sort_order - b.sort_order);
  }

  async listItems(runId: string) {
    return [...this.items.values()].filter((i) => i.run_id === runId);
  }

  async createItems(runId: string, templates: TemplateRow[]) {
    const created = templates.map((t) => {
      const item: KickoffRunItemRow = {
        id: `item-${++this.itemSeq}`,
        run_id: runId,
        template_id: t.id,
        status: 'pending',
        result_path: null,
        attempts: 0,
        next_attempt_at: null,
        error: null,
        error_code: null
      };
      this.items.set(item.id, item);
      return item;
    });
    return created;
  }

  async claimRun(runId: string, now: Date) {
    const run = this.runs.get(runId);
    if (!run) return null;
    const stuck = run.status === 'running'
      && run.updated_at
      && new Date(run.updated_at).getTime() <= now.getTime() - 5 * 60 * 1000;
    if (run.status !== 'pending' && !stuck) return null;
    const claimed = {
      ...run,
      status: 'running' as const,
      started_at: now.toISOString(),
      updated_at: now.toISOString(),
      attempts: run.attempts + 1
    };
    this.runs.set(runId, claimed);
    return claimed;
  }

  async updateRun(runId: string, patch: Partial<KickoffRunRow>) {
    const run = this.runs.get(runId);
    if (!run) return;
    this.runs.set(runId, { ...run, ...patch, updated_at: new Date().toISOString() });
  }

  async updateItem(itemId: string, patch: Partial<KickoffRunItemRow>) {
    const item = this.items.get(itemId);
    if (!item) return;
    this.items.set(itemId, { ...item, ...patch });
  }

  async insertAudit(action: string, run: KickoffRunRow, data: Record<string, unknown>) {
    this.audits.push({ action, runId: run.id, data });
  }

  async listDueRuns(limit: number, now: Date) {
    return [...this.runs.values()]
      .filter((r) => {
        if (r.status === 'pending') return !r.next_attempt_at || new Date(r.next_attempt_at) <= now;
        if (r.status === 'running') {
          return !!r.updated_at && new Date(r.updated_at).getTime() <= now.getTime() - 5 * 60 * 1000;
        }
        return false;
      })
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .slice(0, limit);
  }

  async resetFailedItems(runId: string) {
    let count = 0;
    for (const item of this.items.values()) {
      if (item.run_id === runId && item.status === 'failed') {
        this.items.set(item.id, { ...item, status: 'pending', error: null, error_code: null, next_attempt_at: null });
        count++;
      }
    }
    return count;
  }
}

class FakeStorage implements KickoffStoragePort {
  files = new Map<string, Uint8Array>();
  copyCalls: Array<{ source: string; dest: string }> = [];
  failCopySources = new Set<string>();
  failDownloadSources = new Set<string>();

  async ensureBucket() {}

  async copyObject(sourcePath: string, destPath: string) {
    this.copyCalls.push({ source: sourcePath, dest: destPath });
    if (this.failCopySources.has(sourcePath)) {
      return { ok: false as const, error: 'copy exploded', code: 'storage_copy_failed' };
    }
    const bytes = this.files.get(sourcePath);
    if (!bytes) return { ok: false as const, error: 'source not found', code: 'not_found' };
    this.files.set(destPath, bytes);
    return { ok: true as const };
  }

  async downloadObject(path: string) {
    if (this.failDownloadSources.has(path)) return { ok: false as const, error: 'download exploded' };
    const bytes = this.files.get(path);
    if (!bytes) return { ok: false as const, error: 'not found' };
    return { ok: true as const, bytes, contentType: 'application/pdf' };
  }

  async uploadObject(path: string, bytes: Uint8Array, _contentType: string | null) {
    this.files.set(path, bytes);
    return { ok: true as const };
  }

  async listObjects(prefix: string) {
    return [...this.files.keys()].filter((k) => k.startsWith(prefix));
  }
}

function pendingRun(overrides: Partial<KickoffRunRow> = {}): KickoffRunRow {
  return {
    id: 'run-1',
    project_id: 'proj-1',
    project_name: 'Torre Norte',
    project_type: 'general',
    org_id: 'org-1',
    set_id: null,
    set_version: null,
    status: 'pending',
    attempts: 0,
    next_attempt_at: null,
    idempotency_key: 'kickoff:proj-1:general',
    destination_path: null,
    error: null,
    error_code: null,
    skipped_reason: null,
    created_at: NOW.toISOString(),
    started_at: null,
    finished_at: null,
    updated_at: NOW.toISOString(),
    ...overrides
  };
}

function template(overrides: Partial<TemplateRow> = {}): TemplateRow {
  return {
    id: 'tpl-1',
    set_id: 'set-1',
    org_id: 'org-1',
    source: 'atlas_storage',
    storage_path: 'org-1/templates/set-1/brief.pdf',
    drive_file_id: null,
    target_subfolder: null,
    target_name: '{project_name} — Brief {date}.pdf',
    sort_order: 1,
    version: 1,
    ...overrides
  };
}

function setup() {
  const store = new FakeStore();
  const storage = new FakeStorage();
  store.sets.set('set-1', makeSet());
  storage.files.set('org-1/templates/set-1/brief.pdf', new Uint8Array([1, 2, 3]));
  return { store, storage, deps: { store, storage, now: () => new Date(NOW) } };
}

describe('atlas-kickoff worker core', () => {
  it('copies every template into <org_id>/<project_id>/ and marks the run done', async () => {
    const { store, storage, deps } = setup();
    store.templates.set('tpl-1', template());
    store.templates.set('tpl-2', template({
      id: 'tpl-2',
      storage_path: 'org-1/templates/set-1/contrato.pdf',
      target_name: 'Contrato.pdf',
      target_subfolder: 'Contratos',
      sort_order: 2
    }));
    storage.files.set('org-1/templates/set-1/contrato.pdf', new Uint8Array([4]));
    store.addRun(pendingRun());

    const result = await processKickoffRun(deps, 'run-1');

    expect(result.ok).toBe(true);
    expect(result.status).toBe('done');
    expect(result.copied).toBe(2);
    expect(storage.files.has('org-1/proj-1/Torre Norte — Brief 2026-12-07.pdf')).toBe(true);
    expect(storage.files.has('org-1/proj-1/Contratos/Contrato.pdf')).toBe(true);
    const run = await store.getRun('run-1');
    expect(run?.status).toBe('done');
    expect(run?.set_id).toBe('set-1');
    expect(run?.set_version).toBe(1);
    expect(run?.finished_at).not.toBeNull();
    expect(store.audits.map((a) => a.action)).toContain('kickoff.run.started');
    expect(store.audits.map((a) => a.action)).toContain('kickoff.run.completed');
    expect(store.audits.filter((a) => a.action === 'kickoff.item.copied')).toHaveLength(2);
  });

  it('finishes done with skipped reason when no template set exists', async () => {
    const { store, deps } = setup();
    store.sets.clear();
    store.addRun(pendingRun());

    const result = await processKickoffRun(deps, 'run-1');

    expect(result.ok).toBe(true);
    expect(result.status).toBe('done');
    expect(result.skippedReason).toBe('no_template_set');
    const run = await store.getRun('run-1');
    expect(run?.skipped_reason).toBe('no_template_set');
  });

  it('fails the run with a clear error when the set destination is Drive (phase 2)', async () => {
    const { store, storage, deps } = setup();
    store.sets.set('set-1', makeSet({ destination: 'drive' }));
    store.templates.set('tpl-1', template());
    store.addRun(pendingRun());

    const result = await processKickoffRun(deps, 'run-1');

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('drive_destination_not_implemented');
    expect(storage.copyCalls).toHaveLength(0);
    const run = await store.getRun('run-1');
    expect(run?.status).toBe('failed');
    expect(run?.error_code).toBe('drive_destination_not_implemented');
  });

  it('fails a Drive template terminally but still copies the Storage ones', async () => {
    const { store, storage, deps } = setup();
    store.templates.set('tpl-1', template());
    store.templates.set('tpl-2', template({
      id: 'tpl-2',
      source: 'drive',
      storage_path: null,
      drive_file_id: 'drive-abc',
      target_name: 'DriveDoc.pdf',
      sort_order: 2
    }));
    store.addRun(pendingRun());

    const result = await processKickoffRun(deps, 'run-1');

    expect(result.status).toBe('failed');
    expect(result.copied).toBe(1);
    expect(result.failed).toBe(1);
    const items = await store.listItems('run-1');
    expect(items.find((i) => i.template_id === 'tpl-2')?.error_code).toBe('drive_template_not_implemented');
    expect(storage.copyCalls).toHaveLength(1);
  });

  it('retries only the failed items and skips the already copied ones', async () => {
    const { store, storage, deps } = setup();
    store.templates.set('tpl-1', template());
    store.templates.set('tpl-2', template({
      id: 'tpl-2',
      storage_path: 'org-1/templates/set-1/contrato.pdf',
      target_name: 'Contrato.pdf',
      sort_order: 2
    }));
    storage.files.set('org-1/templates/set-1/contrato.pdf', new Uint8Array([4]));
    storage.failCopySources.add('org-1/templates/set-1/contrato.pdf');
    storage.failDownloadSources.add('org-1/templates/set-1/contrato.pdf');
    store.addRun(pendingRun());

    const first = await processKickoffRun(deps, 'run-1');
    expect(first.status).toBe('pending');
    expect(first.copied).toBe(1);
    expect(first.failed).toBe(1);
    let run = await store.getRun('run-1');
    expect(run?.next_attempt_at).not.toBeNull();

    storage.failCopySources.clear();
    storage.failDownloadSources.clear();
    const second = await processKickoffRun(deps, 'run-1');
    expect(second.status).toBe('done');
    expect(second.copied).toBe(1);
    expect(storage.copyCalls.filter((c) => c.source === 'org-1/templates/set-1/brief.pdf')).toHaveLength(1);
    run = await store.getRun('run-1');
    expect(run?.status).toBe('done');
  });

  it('does not reprocess a finished run', async () => {
    const { store, storage, deps } = setup();
    store.templates.set('tpl-1', template());
    store.addRun(pendingRun());
    await processKickoffRun(deps, 'run-1');
    const callsAfterFirst = storage.copyCalls.length;

    const again = await processKickoffRun(deps, 'run-1');
    expect(again.ok).toBe(true);
    expect(again.status).toBe('done');
    expect(storage.copyCalls.length).toBe(callsAfterFirst);
  });

  it('refuses to process a run that is already running', async () => {
    const { store, deps } = setup();
    store.templates.set('tpl-1', template());
    store.addRun(pendingRun({ status: 'running', updated_at: NOW.toISOString() }));

    const result = await processKickoffRun(deps, 'run-1');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('run_not_claimable');
  });

  it('exhausts retries after 5 attempts and marks the run failed', async () => {
    const { store, storage, deps } = setup();
    store.templates.set('tpl-1', template());
    storage.failCopySources.add('org-1/templates/set-1/brief.pdf');
    storage.failDownloadSources.add('org-1/templates/set-1/brief.pdf');
    store.addRun(pendingRun());

    let last = await processKickoffRun(deps, 'run-1');
    for (let i = 0; i < 4; i++) last = await processKickoffRun(deps, 'run-1');
    expect(last.status).toBe('failed');
    const items = await store.listItems('run-1');
    expect(items[0].attempts).toBe(5);
    const run = await store.getRun('run-1');
    expect(run?.status).toBe('failed');
    expect(run?.error_code).toBe('storage_copy_failed');
  });

  it('sweeps due runs and leaves not-due runs alone', async () => {
    const { store, storage, deps } = setup();
    store.templates.set('tpl-1', template());
    store.addRun(pendingRun({ id: 'run-1' }));
    store.addRun(pendingRun({
      id: 'run-2',
      project_id: 'proj-2',
      idempotency_key: 'kickoff:proj-2:general',
      status: 'running',
      updated_at: '2026-12-07T18:00:00.000Z'
    }));
    store.addRun(pendingRun({
      id: 'run-3',
      project_id: 'proj-3',
      idempotency_key: 'kickoff:proj-3:general',
      next_attempt_at: '2026-12-07T20:00:00.000Z'
    }));

    const swept = await sweepDueKickoffRuns(deps, 10);
    expect(swept.processed).toBe(2);
    expect((await store.getRun('run-1'))?.status).toBe('done');
    expect((await store.getRun('run-2'))?.status).toBe('done');
    expect((await store.getRun('run-3'))?.status).toBe('pending');
    expect(storage.copyCalls.length).toBe(2);
  });

  it('retries a failed run by resetting only its failed items', async () => {
    const { store, storage, deps } = setup();
    store.templates.set('tpl-1', template());
    store.templates.set('tpl-2', template({
      id: 'tpl-2',
      storage_path: 'org-1/templates/set-1/contrato.pdf',
      target_name: 'Contrato.pdf',
      sort_order: 2
    }));
    storage.files.set('org-1/templates/set-1/contrato.pdf', new Uint8Array([4]));
    store.addRun(pendingRun());
    storage.failCopySources.add('org-1/templates/set-1/contrato.pdf');
    storage.failDownloadSources.add('org-1/templates/set-1/contrato.pdf');
    await processKickoffRun(deps, 'run-1');
    // Exhaust the failing item so the run is failed.
    for (let i = 0; i < 4; i++) await processKickoffRun(deps, 'run-1');
    expect((await store.getRun('run-1'))?.status).toBe('failed');

    const retried = await retryKickoffRun(deps, 'run-1');
    expect(retried.ok).toBe(true);
    expect(retried.resetItems).toBe(1);
    const run = await store.getRun('run-1');
    expect(run?.status).toBe('pending');
    expect(run?.attempts).toBe(0);

    storage.failCopySources.clear();
    storage.failDownloadSources.clear();
    const done = await processKickoffRun(deps, 'run-1');
    expect(done.status).toBe('done');
    expect(done.copied).toBe(1);
  });

  it('returns run_not_found for an unknown run id', async () => {
    const { deps } = setup();
    const result = await processKickoffRun(deps, 'missing');
    expect(result.ok).toBe(false);
    expect(result.error).toBe('run_not_found');
  });
});
