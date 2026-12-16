/**
 * The MCP server: every registry tool, run for the local operator with the
 * credentials from the environment. One budget and order counter are shared
 * by every call of this process.
 */

import { McpServer } from '@modelcontextprotocol/server'

import { registerTools } from './adapters/mcp.js'
import type { ToolDeps } from './tools/registry.js'
import { SERVER_NAME, SERVER_VERSION } from './version.js'

export function createServer(deps: ToolDeps): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION })
  registerTools(server, async () => deps)
  return server
}
