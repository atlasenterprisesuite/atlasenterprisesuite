import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

// The production readiness workflow runs test:unit. Exercise the exact same
// server-side Node contract tests there, without any live Suno credential.
describe('Suno server contracts under Creator readiness CI', () => {
  for (const file of ['tests/node/atlas-suno-audio.test.mjs', 'tests/node/atlas-suno-creator.test.mjs']) {
    it(file, () => {
      const result = spawnSync(process.execPath, ['--test', file], {
        cwd: process.cwd(), encoding: 'utf8', timeout: 15000
      });
      expect(result.error).toBeUndefined();
      expect(result.status, result.stdout + result.stderr).toBe(0);
    }, 20000);
  }
});
