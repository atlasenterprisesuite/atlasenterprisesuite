// ATLAS project kick-off automation — worker core (phase 1, ATLAS Storage).
// Runtime-independent: the store and storage ports are injected, so Vitest
// can exercise the whole run lifecycle with fakes. The Deno entrypoint
// (supabase/functions/atlas-project-kickoff/index.ts) adapts the real
// Supabase client to these ports. Drive is rejected explicitly, never
// silently; a missing template set finishes the run as done/skipped.
import {
  KICKOFF_LIMITS,
  buildDestinationPath,
  destinationError,
  isRetryableCopyError,
  nextAttemptAt,
  resolveTargetName,
  resolveUniqueName,
  templateSourceError,
  type KickoffRunItemRow,
  type KickoffRunRow,
  type KickoffRunStatus,
  type KickoffTemplate,
  type KickoffTemplateSet
} from './atlas-kickoff.ts';

export type { KickoffRunRow, KickoffRunItemRow, KickoffTemplateSet, KickoffTemplate };

export type KickoffStore = {
  getRun(runId: string): Promise<KickoffRunRow | null>;
  getSet(setId: string): Promise<KickoffTemplateSet | null>;
  resolveSet(orgId: string, projectType: string): Promise<KickoffTemplateSet | null>;
  listTemplates(setId: string, version: number): Promise<KickoffTemplate[]>;
  listItems(runId: string): Promise<KickoffRunItemRow[]>;
  createItems(runId: string, templates: KickoffTemplate[]): Promise<KickoffRunItemRow[]>;
  claimRun(runId: string, now: Date): Promise<KickoffRunRow | null>;
  updateRun(runId: string, patch: Partial<KickoffRunRow>): Promise<void>;
  updateItem(itemId: string, patch: Partial<KickoffRunItemRow>): Promise<void>;
  insertAudit(action: string, run: KickoffRunRow, data: Record<string, unknown>): Promise<void>;
  listDueRuns(limit: number, now: Date): Promise<KickoffRunRow[]>;
  resetFailedItems(runId: string): Promise<number>;
};

export type KickoffStoragePort = {
  ensureBucket(): Promise<void>;
  copyObject(
    sourcePath: string,
    destPath: string
  ): Promise<{ ok: true } | { ok: false; error: string; code: string }>;
  downloadObject(
    path: string
  ): Promise<
    | { ok: true; bytes: Uint8Array; contentType: string | null }
    | { ok: false; error: string }
  >;
  uploadObject(
    path: string,
    bytes: Uint8Array,
    contentType: string | null
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  listObjects(prefix: string): Promise<string[]>;
};

export type KickoffWorkerDeps = {
  store: KickoffStore;
  storage: KickoffStoragePort;
  now?: () => Date;
};

export type KickoffRunResult = {
  ok: boolean;
  status: KickoffRunStatus;
  error?: string;
  errorCode?: string;
  skippedReason?: string | null;
  copied: number;
  failed: number;
};

function nowOf(deps: KickoffWorkerDeps): Date {
  return deps.now ? deps.now() : new Date();
}

async function audit(
  store: KickoffStore,
  action: string,
  run: KickoffRunRow,
  data: Record<string, unknown>
): Promise<void> {
  try {
    await store.insertAudit(action, run, { ...data, actor: 'system:kickoff' });
  } catch {
    // Audit is best-effort; a failed audit write never fails the run.
  }
}

async function mapPool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return results;
}

export async function processKickoffRun(
  deps: KickoffWorkerDeps,
  runId: string
): Promise<KickoffRunResult> {
  const { store, storage } = deps;
  const now = nowOf(deps);
  const empty = { copied: 0, failed: 0 };

  const existing = await store.getRun(runId);
  if (!existing) return { ok: false, status: 'pending', error: 'run_not_found', ...empty };
  if (existing.status === 'done') {
    return { ok: true, status: 'done', skippedReason: existing.skipped_reason, ...empty };
  }
  if (existing.status === 'failed') {
    return { ok: false, status: 'failed', error: 'run_failed_retry_required', ...empty };
  }
  const run = await store.claimRun(runId, now);
  if (!run) return { ok: false, status: existing.status, error: 'run_not_claimable', ...empty };

  await audit(store, 'kickoff.run.started', run, { project_id: run.project_id });

  const set = run.set_id
    ? await store.getSet(run.set_id)
    : await store.resolveSet(run.org_id, run.project_type);
  if (run.set_id && !set) {
    await store.updateRun(run.id, {
      status: 'failed',
      error: 'The frozen template set no longer exists.',
      error_code: 'template_set_not_found',
      finished_at: now.toISOString()
    });
    await audit(store, 'kickoff.run.failed', run, { error_code: 'template_set_not_found' });
    return { ok: false, status: 'failed', errorCode: 'template_set_not_found', ...empty };
  }
  if (!set) {
    await store.updateRun(run.id, {
      status: 'done',
      skipped_reason: 'no_template_set',
      finished_at: now.toISOString()
    });
    await audit(store, 'kickoff.run.completed', run, { skipped: 'no_template_set' });
    return { ok: true, status: 'done', skippedReason: 'no_template_set', ...empty };
  }

  const driveError = destinationError(set);
  if (driveError) {
    await store.updateRun(run.id, {
      status: 'failed',
      error: 'Google Drive destination is phase 2 and is not implemented in this phase.',
      error_code: driveError,
      finished_at: now.toISOString()
    });
    await audit(store, 'kickoff.run.failed', run, { error_code: driveError });
    return { ok: false, status: 'failed', errorCode: driveError, ...empty };
  }

  await store.updateRun(run.id, { set_id: set.id, set_version: set.version });

  try {
    await storage.ensureBucket();
  } catch {
    await store.updateRun(run.id, {
      status: 'failed',
      error: 'Template storage is unavailable.',
      error_code: 'storage_unavailable',
      finished_at: now.toISOString()
    });
    await audit(store, 'kickoff.run.failed', run, { error_code: 'storage_unavailable' });
    return { ok: false, status: 'failed', errorCode: 'storage_unavailable', ...empty };
  }

  const templates = await store.listTemplates(set.id, set.version);
  if (!templates.length) {
    await store.updateRun(run.id, {
      status: 'done',
      skipped_reason: 'empty_template_set',
      finished_at: now.toISOString()
    });
    await audit(store, 'kickoff.run.completed', run, { skipped: 'empty_template_set' });
    return { ok: true, status: 'done', skippedReason: 'empty_template_set', ...empty };
  }

  let items = await store.listItems(run.id);
  if (!items.length) items = await store.createItems(run.id, templates);
  const templateById = new Map(templates.map((t) => [t.id, t]));
  const orderedItems = [...items].sort(
    (a, b) => (templateById.get(a.template_id)?.sort_order ?? 0) - (templateById.get(b.template_id)?.sort_order ?? 0)
  );

  const destinationPrefix = `${run.org_id}/${run.project_id}/`;
  const takenNames = new Set<string>();
  try {
    for (const path of await storage.listObjects(destinationPrefix)) {
      const base = path.split('/').pop();
      if (base) takenNames.add(base);
    }
  } catch {
    // Collision check degrades to the names of already copied items.
  }
  for (const item of items) {
    if (item.status === 'copied' && item.result_path) {
      const base = item.result_path.split('/').pop();
      if (base) takenNames.add(base);
    }
  }

  const datePart = String(run.created_at ?? '').slice(0, 10) || now.toISOString().slice(0, 10);

  type ItemOutcome = { outcome: 'copied' | 'skipped' | 'failed'; terminal: boolean; errorCode?: string };
  const outcomes = await mapPool(orderedItems, KICKOFF_LIMITS.MAX_PARALLEL_COPIES, async (item): Promise<ItemOutcome> => {
    if (item.status === 'copied') return { outcome: 'skipped', terminal: false };

    const failItem = async (
      errorCode: string,
      message: string,
      terminal: boolean
    ): Promise<ItemOutcome> => {
      const attempts = item.attempts + 1;
      const exhausted = attempts >= KICKOFF_LIMITS.MAX_ITEM_ATTEMPTS;
      await store.updateItem(item.id, {
        status: 'failed',
        attempts,
        error: message,
        error_code: errorCode,
        next_attempt_at: terminal || exhausted ? null : nextAttemptAt(now, attempts)
      });
      return { outcome: 'failed', terminal: terminal || exhausted, errorCode };
    };

    const template = templateById.get(item.template_id);
    if (!template) {
      return failItem('template_missing', 'Template no longer exists in the frozen set version.', true);
    }
    const sourceError = templateSourceError(template);
    if (sourceError) {
      return failItem(sourceError, 'Google Drive template source is phase 2 and is not implemented in this phase.', true);
    }
    if (!template.storage_path) {
      return failItem('template_not_found', 'Template has no Storage path.', true);
    }

    let targetName: string;
    try {
      targetName = resolveTargetName(template, { projectName: run.project_name, date: datePart });
    } catch {
      return failItem('invalid_template_name', 'Template target name has an unknown placeholder.', true);
    }
    const uniqueName = resolveUniqueName(targetName, takenNames);
    const destPath = buildDestinationPath(run.org_id, run.project_id, template.target_subfolder, uniqueName);

    const copy = await storage.copyObject(template.storage_path, destPath);
    if (copy.ok) {
      await store.updateItem(item.id, {
        status: 'copied',
        result_path: destPath,
        error: null,
        error_code: null,
        next_attempt_at: null
      });
      takenNames.add(uniqueName);
      await audit(store, 'kickoff.item.copied', run, {
        template_id: template.id,
        result_path: destPath
      });
      return { outcome: 'copied', terminal: false };
    }
    if (copy.code === 'not_found') {
      return failItem('template_not_found', 'Template source file not found in Storage.', true);
    }

    // Copy failed: fall back to download + upload once before giving up.
    const downloaded = await storage.downloadObject(template.storage_path).catch(() => null);
    if (downloaded && downloaded.ok) {
      const uploaded = await storage.uploadObject(destPath, downloaded.bytes, downloaded.contentType).catch(() => null);
      if (uploaded && uploaded.ok) {
        await store.updateItem(item.id, {
          status: 'copied',
          result_path: destPath,
          error: null,
          error_code: null,
          next_attempt_at: null
        });
        takenNames.add(uniqueName);
        await audit(store, 'kickoff.item.copied', run, {
          template_id: template.id,
          result_path: destPath,
          fallback: 'download_upload'
        });
        return { outcome: 'copied', terminal: false };
      }
    }
    return failItem(
      'storage_copy_failed',
      copy.error || 'Storage copy failed.',
      !isRetryableCopyError('storage_copy_failed')
    );
  });

  const copied = outcomes.filter((o) => o.outcome === 'copied').length;
  const failedItems = outcomes.filter((o) => o.outcome === 'failed');
  const terminalFailure = failedItems.find((o) => o.terminal);

  if (terminalFailure) {
    await store.updateRun(run.id, {
      status: 'failed',
      error: `Kick-off failed: ${terminalFailure.errorCode ?? 'item_failed'}.`,
      error_code: terminalFailure.errorCode ?? 'item_failed',
      finished_at: now.toISOString()
    });
    await audit(store, 'kickoff.run.failed', run, { error_code: terminalFailure.errorCode });
    return { ok: false, status: 'failed', errorCode: terminalFailure.errorCode, copied, failed: failedItems.length };
  }

  if (failedItems.length) {
    const nextAttempts = (await store.listItems(run.id))
      .filter((i) => i.status === 'failed' && i.next_attempt_at)
      .map((i) => i.next_attempt_at as string)
      .sort();
    await store.updateRun(run.id, {
      status: 'pending',
      next_attempt_at: nextAttempts[0] ?? nextAttemptAt(now, run.attempts)
    });
    return { ok: true, status: 'pending', copied, failed: failedItems.length };
  }

  await store.updateRun(run.id, {
    status: 'done',
    destination_path: destinationPrefix,
    error: null,
    error_code: null,
    finished_at: now.toISOString()
  });
  await audit(store, 'kickoff.run.completed', run, { copied, project_id: run.project_id });
  return { ok: true, status: 'done', copied, failed: 0 };
}

export async function sweepDueKickoffRuns(
  deps: KickoffWorkerDeps,
  limit = 10
): Promise<{ processed: number; succeeded: number; failed: number; error?: string }> {
  const now = nowOf(deps);
  let due: KickoffRunRow[];
  try {
    due = await deps.store.listDueRuns(limit, now);
  } catch {
    return { processed: 0, succeeded: 0, failed: 0, error: 'sweep_failed' };
  }
  let succeeded = 0;
  let failed = 0;
  for (const run of due) {
    try {
      const result = await processKickoffRun(deps, run.id);
      if (result.ok) succeeded++;
      else failed++;
    } catch {
      failed++;
    }
  }
  return { processed: due.length, succeeded, failed };
}

export async function retryKickoffRun(
  deps: KickoffWorkerDeps,
  runId: string
): Promise<{ ok: boolean; resetItems?: number; error?: string }> {
  const run = await deps.store.getRun(runId);
  if (!run) return { ok: false, error: 'run_not_found' };
  if (run.status !== 'failed') return { ok: false, error: 'run_not_retryable' };
  const resetItems = await deps.store.resetFailedItems(runId);
  await deps.store.updateRun(runId, {
    status: 'pending',
    attempts: 0,
    error: null,
    error_code: null,
    next_attempt_at: null,
    finished_at: null,
    started_at: null
  });
  return { ok: true, resetItems };
}
