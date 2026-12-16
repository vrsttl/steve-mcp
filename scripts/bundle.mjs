// Builds steve-mcp.mcpb, the Claude Desktop one-click extension: bundles the
// server into mcpb/server/, validates mcpb/manifest.json and packs mcpb/.
// Usage: node scripts/bundle.mjs

import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
// Run the CLI's JavaScript entry through Node: the node_modules/.bin shim is a
// shell script on Windows, which execFileSync cannot start without a shell.
const mcpbPkg = `${root}node_modules/@anthropic-ai/mcpb/`
const { bin } = JSON.parse(readFileSync(`${mcpbPkg}package.json`, 'utf8'))
const mcpbCli = `${mcpbPkg}${typeof bin === 'string' ? bin : bin.mcpb}`
const run = (args) => execFileSync(process.execPath, args, { cwd: root, stdio: 'inherit' })

rmSync(`${root}mcpb/server`, { recursive: true, force: true })
rmSync(`${root}steve-mcp.mcpb`, { force: true })
run([`${root}scripts/build.mjs`, `${root}mcpb/server/steve-mcp.js`])
// The bundle is ESM. Mark it so Node 22.0 to 22.6, which do not detect module
// syntax, load it as ESM too (the packed tree has no other package.json).
writeFileSync(`${root}mcpb/server/package.json`, `${JSON.stringify({ type: 'module' })}\n`)
run([mcpbCli, 'validate', 'mcpb/manifest.json'])
run([mcpbCli, 'pack', 'mcpb', 'steve-mcp.mcpb'])
run([mcpbCli, 'info', 'steve-mcp.mcpb'])
