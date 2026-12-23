// ATLAS project kick-off automation — phase 1 (ATLAS Storage).
// Pure, runtime-independent helpers: no Deno, no npm: imports, so Vitest
// can import this module directly. Google Drive is phase 2 and is rejected
// explicitly by destinationError / templateSourceError, never silently.
export const KICKOFF_LIMITS = {
  MAX_TEMPLATES_PER_SET: 25,
  MAX_PARALLEL_COPIES: 5,
  MAX_ITEM_ATTEMPTS: 5,
  BACKOFF_MINUTES: [1, 5, 15],
  STUCK_RUNNING_MINUTES: 5,
  SLA_SECONDS: 120,
  KICKOFF_BUCKET: 'atlas-kickoff',
  MAX_TEMPLATE_NAME_LENGTH: 200
} as const;

export type KickoffDestination = 'atlas_storage' | 'drive';

export type KickoffTemplateSet = {
  id: string;
  org_id: string;
  name: string;
  project_type: string;
  is_default: boolean;
  is_active: boolean;
  destination: KickoffDestination;
  version: number;
};

export type KickoffTemplate = {
  id: string;
  set_id: string;
  org_id: string;
  source: KickoffDestination;
  storage_path: string | null;
  drive_file_id: string | null;
  target_subfolder: string | null;
  target_name: string;
  sort_order: number;
  version: number;
};

export type KickoffRunStatus = 'pending' | 'running' | 'done' | 'failed';

export type KickoffRunRow = {
  id: string;
  project_id: string;
  project_name: string;
  project_type: string;
  org_id: string;
  set_id: string | null;
  set_version: number | null;
  status: KickoffRunStatus;
  attempts: number;
  next_attempt_at: string | null;
  idempotency_key: string;
  destination_path: string | null;
  error: string | null;
  error_code: string | null;
  skipped_reason: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string | null;
};

export type KickoffRunItemStatus = 'pending' | 'copied' | 'failed' | 'skipped';

export type KickoffRunItemRow = {
  id: string;
  run_id: string;
  template_id: string;
  status: KickoffRunItemStatus;
  result_path: string | null;
  attempts: number;
  next_attempt_at: string | null;
  error: string | null;
  error_code: string | null;
};

const PROJECT_TYPE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const FORBIDDEN_NAME_CHARS = /[<>:"/\\|?*{}\u0000-\u001f]/g;
const KNOWN_PLACEHOLDERS = new Set(['project_name', 'date']);

export function normalizeProjectType(value: unknown): string {
  const normalized = String(value ?? '').trim().toLowerCase();
  return PROJECT_TYPE_PATTERN.test(normalized) ? normalized : 'general';
}

export function buildIdempotencyKey(projectId: string, projectType: string): string {
  return `kickoff:${projectId}:${normalizeProjectType(projectType)}`;
}

export function resolveTemplateSet(
  sets: KickoffTemplateSet[],
  projectType: string
): KickoffTemplateSet | null {
  const type = normalizeProjectType(projectType);
  const active = sets.filter((s) => s.is_active);
  const pick = (candidates: KickoffTemplateSet[]): KickoffTemplateSet | null => {
    if (!candidates.length) return null;
    const sorted = [...candidates].sort((a, b) => b.version - a.version || (a.id < b.id ? -1 : 1));
    return sorted[0];
  };
  return pick(active.filter((s) => s.is_default && s.project_type === type))
    ?? pick(active.filter((s) => s.is_default && s.project_type === 'general'));
}

export function sanitizeFileName(name: string): string {
  let cleaned = String(name ?? '')
    .replace(/\s+/g, ' ')
    .replace(FORBIDDEN_NAME_CHARS, '-')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '');
  if (cleaned.length > KICKOFF_LIMITS.MAX_TEMPLATE_NAME_LENGTH) {
    cleaned = cleaned.slice(0, KICKOFF_LIMITS.MAX_TEMPLATE_NAME_LENGTH).replace(/[.\s]+$/, '');
  }
  return cleaned || 'archivo';
}

export function resolveTargetName(
  template: { target_name: string },
  input: { projectName: string; date: string }
): string {
  const raw = String(template.target_name ?? '');
  for (const match of raw.matchAll(/\{([a-z_]+)\}/g)) {
    if (!KNOWN_PLACEHOLDERS.has(match[1])) throw new Error('invalid_template_name');
  }
  const resolved = raw
    .replaceAll('{project_name}', input.projectName)
    .replaceAll('{date}', input.date);
  return sanitizeFileName(resolved);
}

export function resolveUniqueName(baseName: string, existing: Set<string> | string[]): string {
  const taken = existing instanceof Set ? existing : new Set(existing);
  if (!taken.has(baseName)) return baseName;
  const dot = baseName.lastIndexOf('.');
  const hasExtension = dot > 0 && baseName.length - dot <= 11;
  const stem = hasExtension ? baseName.slice(0, dot) : baseName;
  const extension = hasExtension ? baseName.slice(dot) : '';
  let index = 2;
  while (taken.has(`${stem} (${index})${extension}`)) index++;
  return `${stem} (${index})${extension}`;
}

export function buildDestinationPath(
  orgId: string,
  projectId: string,
  subfolder: string | null | undefined,
  fileName: string
): string {
  const segments = [orgId, projectId];
  if (subfolder) {
    for (const part of String(subfolder).split('/')) {
      const cleaned = sanitizeFileName(part);
      if (cleaned && cleaned !== 'archivo') segments.push(cleaned);
    }
  }
  segments.push(sanitizeFileName(fileName));
  return segments.join('/');
}

export function nextAttemptDelayMinutes(attempts: number): number | null {
  if (attempts >= KICKOFF_LIMITS.MAX_ITEM_ATTEMPTS) return null;
  const backoff = KICKOFF_LIMITS.BACKOFF_MINUTES;
  return backoff[Math.min(Math.max(attempts - 1, 0), backoff.length - 1)];
}

export function nextAttemptAt(now: Date, attempts: number): string | null {
  const delay = nextAttemptDelayMinutes(attempts);
  if (delay === null) return null;
  return new Date(now.getTime() + delay * 60 * 1000).toISOString();
}

const TERMINAL_COPY_ERRORS = new Set([
  'template_not_found',
  'template_missing',
  'invalid_template_name',
  'drive_destination_not_implemented',
  'drive_template_not_implemented',
  'template_limit_exceeded'
]);

export function isRetryableCopyError(errorCode: string): boolean {
  return !TERMINAL_COPY_ERRORS.has(errorCode);
}

export function slaSeconds(run: { created_at: string; finished_at: string | null }): number | null {
  if (!run.created_at || !run.finished_at) return null;
  return Math.round(
    (new Date(run.finished_at).getTime() - new Date(run.created_at).getTime()) / 1000
  );
}

export function slaExceeded(run: { created_at: string; finished_at: string | null }): boolean {
  const seconds = slaSeconds(run);
  return seconds !== null && seconds > KICKOFF_LIMITS.SLA_SECONDS;
}

/** Phase 1: Drive is a defined destination but not implemented. Reject loudly. */
export function destinationError(set: { destination: KickoffDestination }): string | null {
  return set.destination === 'drive' ? 'drive_destination_not_implemented' : null;
}

export function templateSourceError(template: { source: KickoffDestination }): string | null {
  return template.source === 'drive' ? 'drive_template_not_implemented' : null;
}

export type KickoffRequestFn = (
  path: string,
  auth: string,
  init?: RequestInit
) => Promise<{ r: { ok: boolean; status: number }; data: unknown }>;

/**
 * Enqueue a kick-off run for a project. Best-effort by design: it never
 * throws and never blocks project creation. A plain insert is used on
 * purpose (not an upsert): the enqueue path needs no UPDATE grant, so a
 * project creator with projects.write can enqueue but cannot tamper with
 * run state through direct PostgREST. On a 409 conflict the existing run
 * is read back by idempotency_key, so a second enqueue for the same
 * project + type is a no-op that returns the existing run.
 */
export async function enqueueKickoffRun(input: {
  request: KickoffRequestFn;
  auth: string;
  orgId: string;
  projectId: string;
  projectName?: string;
  projectType?: string;
  userId: string;
  invokeWorker?: (runId: string) => void | Promise<void>;
}): Promise<{ ok: boolean; runId: string | null; invoked: boolean; error?: string }> {
  try {
    const projectType = normalizeProjectType(input.projectType);
    const idempotencyKey = buildIdempotencyKey(input.projectId, projectType);
    const body = {
      org_id: input.orgId,
      project_id: input.projectId,
      project_name: String(input.projectName ?? ''),
      project_type: projectType,
      status: 'pending',
      idempotency_key: idempotencyKey,
      created_by: input.userId
    };
    const inserted = await input.request('/rest/v1/atlas_kickoff_runs', input.auth, {
      method: 'POST',
      headers: { prefer: 'return=representation' },
      body: JSON.stringify(body)
    });
    let row: unknown = null;
    if (inserted.r.ok) {
      row = Array.isArray(inserted.data) ? inserted.data[0] : inserted.data;
    } else if (inserted.r.status === 409) {
      // A run already exists for this project + type: return it.
      const existing = await input.request(
        `/rest/v1/atlas_kickoff_runs?select=id&idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&limit=1`,
        input.auth
      );
      if (existing.r.ok) row = Array.isArray(existing.data) ? existing.data[0] : existing.data;
    } else {
      return { ok: false, runId: null, invoked: false, error: 'kickoff_enqueue_failed' };
    }
    const runId = row && typeof row === 'object' ? String((row as { id?: unknown }).id ?? '') : '';
    if (!runId) return { ok: false, runId: null, invoked: false, error: 'kickoff_enqueue_failed' };
    let invoked = false;
    if (input.invokeWorker) {
      try {
        const maybe = input.invokeWorker(runId);
        if (maybe && typeof (maybe as Promise<void>).catch === 'function') {
          (maybe as Promise<void>).catch(() => {});
        }
        invoked = true;
      } catch {
        invoked = false;
      }
    }
    return { ok: true, runId, invoked };
  } catch {
    return { ok: false, runId: null, invoked: false, error: 'kickoff_enqueue_failed' };
  }
}
