import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // @cloudflare/workers-oauth-provider imports WorkerEntrypoint from the
    // Workers runtime; unit tests run it in Node against a stand-in.
    alias: { 'cloudflare:workers': fileURLToPath(new URL('./test/helpers/cloudflare-workers.ts', import.meta.url)) },
  },
  test: {
    include: ['test/**/*.test.ts'],
    // Inline it so the alias above applies to its import.
    server: { deps: { inline: ['@cloudflare/workers-oauth-provider'] } },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      reporter: ['text', 'lcov'],
      thresholds: { lines: 100, statements: 100, functions: 100, branches: 100 },
    },
  },
})
