/** The `steve-mcp` bin: MCP over stdio, configured by environment variables. */

import { serveStdio } from '@modelcontextprotocol/server/stdio'

import { main } from './main.js'

const code = main({
  env: process.env,
  nodeVersion: process.versions.node,
  stderr: (line) => process.stderr.write(`${line}\n`),
  serve: serveStdio,
  argv: process.argv.slice(2),
})
if (code !== 0) process.exitCode = code
