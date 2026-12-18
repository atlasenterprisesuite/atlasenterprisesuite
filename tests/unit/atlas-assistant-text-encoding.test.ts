import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { test } from 'vitest';

// Reuse the same dependency-free suite in canonical verify:cloudflare / Consensus CI.
test('ATLAS Assistant encoding recovery and mobile panel contract', () => {
  execFileSync(process.execPath, [
    '--experimental-strip-types', '--test', resolve(process.cwd(), 'tests/node/atlas-assistant-text-encoding.test.mjs')
  ], { encoding: 'utf8', timeout: 15_000 });
}, 20_000);
