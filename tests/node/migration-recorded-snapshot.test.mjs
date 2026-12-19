import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { compareRecordedMigrationSnapshots } from '../../scripts/audit-supabase-migration-history.mjs';

const row = { version: '20261111000000', name: 'example', sourceSha256: 'a'.repeat(64) };
const next = { version: '20261112000000', name: 'next', sourceSha256: 'b'.repeat(64) };
const previous = { schemaVersion: 1, projectId: 'test', observedAt: '2026-11-11T00:00:00Z', migrations: [row] };
const current = { schemaVersion: 1, projectId: 'test', observedAt: '2026-12-19T20:00:00Z', migrations: [row, next] };
const options = { projectId: 'test', now: '2026-12-19T21:00:00Z' };
const check = (before = previous, after = current) => compareRecordedMigrationSnapshots(before, after, options);

test('identifies appended recorded history without authorizing release', () => {
  const report = check();
  assert.equal(report.historyPreserved, true);
  assert.equal(report.unchangedCount, 1);
  assert.deepEqual(report.added, [next]);
  assert.equal(report.ok, false);
  assert.equal(report.replayVerified, false);
  assert.equal(report.databaseMutated, false);
});
test('detects a renamed or changed hash at an existing version', () => {
  const response = check(previous, { ...current, migrations: [{ ...row, name: 'changed', sourceSha256: 'c'.repeat(64) }] });
  assert.equal(response.historyPreserved, false);
  assert.equal(response.changed.length, 1);
});
test('detects removed prior migration records', () => {
  const response = check(previous, { ...current, migrations: [next] });
  assert.equal(response.historyPreserved, false);
  assert.deepEqual(response.removed, [row]);
});
test('rejects stale, future, reversed or cross-project evidence', () => {
  for (const after of [
    { ...current, observedAt: '2026-12-17T20:00:00Z' },
    { ...current, observedAt: '2026-12-20T20:00:00Z' },
    { ...current, observedAt: '2026-11-10T20:00:00Z' },
    { ...current, projectId: 'other' }
  ]) assert.equal(check(previous, after).historyPreserved, false);
});
test('rejects malformed, duplicate, and zero-row inventories', () => {
  for (const migrations of [[], [row, row], [{ ...row, sourceSha256: 'bad' }]]) {
    assert.equal(check(previous, { ...current, migrations }).historyPreserved, false);
  }
});
test('strips irrelevant fields and never emits raw statements', () => {
  const response = check(previous, { ...current, migrations: [row, { ...next, statements: ['private-sql'], secret: 'private-token' }] });
  assert.doesNotMatch(JSON.stringify(response), /private-sql|private-token/);
});

test('CLI records preserved history but exits fail closed and keeps both input files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'atlas-recorded-history-'));
  try {
    const beforeFile = join(dir, 'previous.json');
    const afterFile = join(dir, 'current.json');
    const output = join(dir, 'report.json');
    const beforeText = JSON.stringify(previous);
    const afterText = JSON.stringify({ ...current, observedAt: new Date().toISOString() });
    writeFileSync(beforeFile, beforeText);
    writeFileSync(afterFile, afterText);
    const run = path => spawnSync(process.execPath, [
      'scripts/audit-supabase-migration-history.mjs', '--project-id', 'test',
      '--previous-inventory', beforeFile, '--inventory', afterFile, '--output', path
    ], { encoding: 'utf8' });
    assert.equal(run(output).status, 1);
    assert.equal(JSON.parse(readFileSync(output, 'utf8')).historyPreserved, true);
    assert.equal(JSON.parse(readFileSync(output, 'utf8')).ok, false);
    assert.equal(run(beforeFile).status, 2);
    assert.equal(run(afterFile).status, 2);
    assert.equal(readFileSync(beforeFile, 'utf8'), beforeText);
    assert.equal(readFileSync(afterFile, 'utf8'), afterText);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
