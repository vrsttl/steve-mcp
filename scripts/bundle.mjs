// Builds steve-mcp.mcpb, the Claude Desktop one-click extension: bundles the
// server into mcpb/server/, validates mcpb/manifest.json and packs mcpb/.
// Usage: node scripts/bundle.mjs

import { execFileSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const mcpb = `${root}node_modules/.bin/mcpb`
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' })

rmSync(`${root}mcpb/server`, { recursive: true, force: true })
rmSync(`${root}steve-mcp.mcpb`, { force: true })
run(process.execPath, [`${root}scripts/build.mjs`, `${root}mcpb/server/steve-mcp.js`])
run(mcpb, ['validate', 'mcpb/manifest.json'])
run(mcpb, ['pack', 'mcpb', 'steve-mcp.mcpb'])
run(mcpb, ['info', 'steve-mcp.mcpb'])
