import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Shared Supabase Edge Function modules use Deno-style `npm:` specifiers
    // (e.g. `npm:@modelcontextprotocol/sdk/...`), which Deno resolves natively.
    // Under Vitest the same specifier must resolve to the npm package.
    alias: [{ find: /^npm:(.*)$/, replacement: '$1' }]
  },
  test: {
    // These suites use node:test and must run with Node, not Vitest.
    exclude: [...configDefaults.exclude, 'tests/node/**', 'tools/local-agent/tests/**'],
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./tests/setup.ts']
  }
});
