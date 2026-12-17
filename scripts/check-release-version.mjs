// Release guard CLI, run by .github/workflows/release.yml. Logic: release-version.mjs.
// Usage:
//   node scripts/check-release-version.mjs v1.2.3
//     checks package.json, mcpb/manifest.json and SERVER_VERSION all say 1.2.3
//   node scripts/check-release-version.mjs v1.2.3 --npm-versions versions.json
//     also fails if versions.json (`npm view steve-mcp versions --json`) lists 1.2.3
// Prints the version on success, exits 1 with the reasons on stderr otherwise.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { main } from './release-version.mjs'

process.exitCode = main(process.argv.slice(2), {
  root: fileURLToPath(new URL('..', import.meta.url)),
  readFile: (path) => readFileSync(path, 'utf8'),
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
})
