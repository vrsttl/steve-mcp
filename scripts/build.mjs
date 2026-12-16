// Bundles src/cli.ts and its dependencies into one executable ESM file, so
// the npm package and the MCP Bundle ship no node_modules.
// Usage: node scripts/build.mjs [outfile]   (default dist/steve-mcp.js)

import { chmodSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

const root = fileURLToPath(new URL('..', import.meta.url))
const outfile = process.argv[2] ?? `${root}dist/steve-mcp.js`

await build({
  entryPoints: [`${root}src/cli.ts`],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  legalComments: 'eof',
  logLevel: 'warning',
  banner: {
    // Some bundled CommonJS code calls require(); give ESM output one.
    js: "#!/usr/bin/env node\nimport { createRequire as __steveMcpCreateRequire } from 'node:module';\nconst require = __steveMcpCreateRequire(import.meta.url);",
  },
})
chmodSync(outfile, 0o755)
