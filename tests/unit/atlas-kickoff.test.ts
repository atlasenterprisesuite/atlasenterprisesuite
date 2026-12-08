import { describe, expect, it } from 'vitest';
import {
  buildDestinationPath,
  buildIdempotencyKey,
  destinationError,
  isRetryableCopyError,
  KICKOFF_LIMITS,
  nextAttemptAt,
  nextAttemptDelayMinutes,
  normalizeProjectType,
  resolveTargetName,
  resolveTemplateSet,
  resolveUniqueName,
  sanitizeFileName,
  slaExceeded,
  slaSeconds,
  templateSourceError,
  type KickoffTemplateSet
} from '../../supabase/functions/_shared/atlas-kickoff.ts';

function set(overrides: Partial<KickoffTemplateSet> = {}): KickoffTemplateSet {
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

describe('atlas-kickoff pure helpers', () => {
  it('exposes the v1 limits from the design', () => {
    expect(KICKOFF_LIMITS.MAX_TEMPLATES_PER_SET).toBe(25);
    expect(KICKOFF_LIMITS.MAX_PARALLEL_COPIES).toBe(5);
    expect(KICKOFF_LIMITS.MAX_ITEM_ATTEMPTS).toBe(5);
    expect(KICKOFF_LIMITS.BACKOFF_MINUTES).toEqual([1, 5, 15]);
    expect(KICKOFF_LIMITS.SLA_SECONDS).toBe(120);
    expect(KICKOFF_LIMITS.KICKOFF_BUCKET).toBe('atlas-kickoff');
  });

  it('resolves the default set for the project type', () => {
    const sets = [set({ id: 'general', project_type: 'general' }), set({ id: 'build', project_type: 'build' })];
    expect(resolveTemplateSet(sets, 'build')?.id).toBe('build');
    expect(resolveTemplateSet(sets, 'other')?.id).toBe('general');
  });

  it('returns null when no default set exists', () => {
    expect(resolveTemplateSet([], 'build')).toBeNull();
    expect(resolveTemplateSet([set({ is_default: false })], 'general')).toBeNull();
  });

  it('ignores inactive sets and prefers the type match over the general default', () => {
    const sets = [
      set({ id: 'inactive-build', project_type: 'build', is_active: false }),
      set({ id: 'general', project_type: 'general' })
    ];
    expect(resolveTemplateSet(sets, 'build')?.id).toBe('general');
  });

  it('picks the highest version when two defaults collide for the same type', () => {
    const sets = [set({ id: 'v1', version: 1 }), set({ id: 'v2', version: 2 })];
    expect(resolveTemplateSet(sets, 'general')?.id).toBe('v2');
  });

  it('sanitizes file names without ever producing an empty name', () => {
    expect(sanitizeFileName('Contrato / Final: v2?.docx')).toBe('Contrato - Final- v2-.docx');
    expect(sanitizeFileName('  ...  ')).toBe('archivo');
    expect(sanitizeFileName('')).toBe('archivo');
    expect(sanitizeFileName('a'.repeat(300))).toHaveLength(200);
    expect(sanitizeFileName('Mi   archivo\tfinal.pdf')).toBe('Mi archivo final.pdf');
  });

  it('resolves {project_name} and {date} placeholders and sanitizes the result', () => {
    expect(resolveTargetName(
      { target_name: '{project_name} — Brief {date}.pdf' },
      { projectName: 'Torre / Norte', date: '2026-12-07' }
    )).toBe('Torre - Norte — Brief 2026-12-07.pdf');
  });

  it('rejects unknown placeholders instead of silently mangling the name', () => {
    expect(() => resolveTargetName(
      { target_name: '{project_name} {cliente}.pdf' },
      { projectName: 'Alpha', date: '2026-12-07' }
    )).toThrow('invalid_template_name');
  });

  it('makes duplicate names unique preserving the extension', () => {
    const taken = new Set(['Brief.pdf', 'Brief (2).pdf']);
    expect(resolveUniqueName('Brief.pdf', taken)).toBe('Brief (3).pdf');
    expect(resolveUniqueName('Nuevo.docx', taken)).toBe('Nuevo.docx');
    expect(resolveUniqueName('README', new Set(['README']))).toBe('README (2)');
  });

  it('builds the destination path under <org_id>/<project_id>/', () => {
    expect(buildDestinationPath('org-1', 'proj-1', null, 'Brief.pdf')).toBe('org-1/proj-1/Brief.pdf');
    expect(buildDestinationPath('org-1', 'proj-1', 'Contratos/', 'Contrato.pdf')).toBe('org-1/proj-1/Contratos/Contrato.pdf');
    expect(buildDestinationPath('org-1', 'proj-1', '../escape/./x', 'a.pdf')).toBe('org-1/proj-1/escape/x/a.pdf');
  });

  it('builds a stable idempotency key per project and type', () => {
    expect(buildIdempotencyKey('proj-1', 'build')).toBe('kickoff:proj-1:build');
    expect(buildIdempotencyKey('proj-1', 'build')).toBe(buildIdempotencyKey('proj-1', 'build'));
    expect(buildIdempotencyKey('proj-1', 'general')).not.toBe(buildIdempotencyKey('proj-1', 'build'));
  });

  it('normalizes project types and fails closed to general', () => {
    expect(normalizeProjectType('Build')).toBe('build');
    expect(normalizeProjectType('  ')).toBe('general');
    expect(normalizeProjectType(undefined)).toBe('general');
    expect(normalizeProjectType('bad/type!')).toBe('general');
    expect(normalizeProjectType('a'.repeat(50))).toBe('general');
  });

  it('schedules backoff 1/5/15 minutes and exhausts after 5 attempts', () => {
    expect(nextAttemptDelayMinutes(1)).toBe(1);
    expect(nextAttemptDelayMinutes(2)).toBe(5);
    expect(nextAttemptDelayMinutes(3)).toBe(15);
    expect(nextAttemptDelayMinutes(4)).toBe(15);
    expect(nextAttemptDelayMinutes(5)).toBeNull();
    expect(nextAttemptDelayMinutes(9)).toBeNull();
    const at = nextAttemptAt(new Date('2026-12-07T19:00:00.000Z'), 1);
    expect(at).toBe('2026-12-07T19:01:00.000Z');
    expect(nextAttemptAt(new Date(), 5)).toBeNull();
  });

  it('classifies copy errors into retryable and terminal', () => {
    expect(isRetryableCopyError('storage_copy_failed')).toBe(true);
    expect(isRetryableCopyError('storage_unavailable')).toBe(true);
    expect(isRetryableCopyError('network_error')).toBe(true);
    expect(isRetryableCopyError('template_not_found')).toBe(false);
    expect(isRetryableCopyError('invalid_template_name')).toBe(false);
    expect(isRetryableCopyError('drive_destination_not_implemented')).toBe(false);
    expect(isRetryableCopyError('drive_template_not_implemented')).toBe(false);
  });

  it('measures the 2-minute SLA from the run timestamps', () => {
    const run = { created_at: '2026-12-07T19:00:00.000Z', finished_at: '2026-12-07T19:01:30.000Z' };
    expect(slaSeconds(run)).toBe(90);
    expect(slaExceeded(run)).toBe(false);
    expect(slaExceeded({ ...run, finished_at: '2026-12-07T19:02:01.000Z' })).toBe(true);
    expect(slaSeconds({ created_at: '2026-12-07T19:00:00.000Z', finished_at: null })).toBeNull();
    expect(slaExceeded({ created_at: '2026-12-07T19:00:00.000Z', finished_at: null })).toBe(false);
  });

  it('rejects Drive destinations explicitly in phase 1', () => {
    expect(destinationError(set({ destination: 'drive' }))).toBe('drive_destination_not_implemented');
    expect(destinationError(set({ destination: 'atlas_storage' }))).toBeNull();
    expect(templateSourceError({ source: 'drive' })).toBe('drive_template_not_implemented');
    expect(templateSourceError({ source: 'atlas_storage' })).toBeNull();
  });
});
