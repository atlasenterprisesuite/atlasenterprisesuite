import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../../apps/web/src/lib/creatorLibraryRecovery.ts', import.meta.url), 'utf8');
const { recoverLibrary } = await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source)));

function setup() {
  const controller = new AbortController();
  let projects = 0, assets = 0, retries = 0;
  const options = {
    signal: controller.signal, current: () => true,
    onRetry: () => retries++, delayMs: 1, timeoutMs: 1000
  };
  return {
    controller, options, counts: () => [projects, assets, retries],
    run: read => recoverLibrary(async () => [++projects], signal => read(++assets, signal), options)
  };
}

for (const failure of [new TypeError('offline'), {status: 408}, {status: 502}, {status: 503}, {status: 504}]) {
  test('recovers only the interrupted read ' + (failure.status || 'network'), async () => {
    const f = setup();
    assert.deepEqual(await f.run(async n => { if (n === 1) throw failure; return ['file']; }), [[1], ['file']]);
    assert.deepEqual(f.counts(), [1, 2, 1]);
  });
}
for (const status of [400, 401, 403, 404, 409, 429]) {
  test('stops on ' + status, async () => {
    const f = setup();
    await assert.rejects(f.run(async () => { throw {status}; }));
    assert.deepEqual(f.counts(), [1, 1, 0]);
  });
}
test('limits attempts during prolonged outage', async () => {
  const f = setup();
  await assert.rejects(f.run(async () => { throw {status: 503}; }));
  assert.deepEqual(f.counts(), [1, 2, 1]);
});
test('aborts a stalled request before recovery', async () => {
  const f = setup();
  f.options.timeoutMs = 10;
  let first;
  await f.run(async (n, signal) => {
    if (n === 1) { first = signal; return new Promise(() => {}); }
    assert.ok(first.aborted);
    return [];
  });
  assert.deepEqual(f.counts(), [1, 2, 1]);
});
test('cancellation prevents a retry', async () => {
  const f = setup();
  f.options.onRetry = () => f.controller.abort();
  await assert.rejects(f.run(async () => { throw {status: 503}; }));
  assert.deepEqual(f.counts(), [1, 1, 0]);
});
test('discards late results after organization change', async () => {
  const f = setup();
  await assert.rejects(f.run(async () => { f.options.current = () => false; return ['old']; }));
});
test('rejects invalid payload without retry', async () => {
  const f = setup();
  await assert.rejects(f.run(async () => null));
  assert.deepEqual(f.counts(), [1, 1, 0]);
});
