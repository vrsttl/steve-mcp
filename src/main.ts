/**
 * Startup: check Node, read the configuration from the environment and serve
 * MCP over stdio. A bad configuration ends here with one readable line on
 * stderr (never a secret) and exit code 1, before anything talks to Steve.
 */

import { dirname, join } from 'node:path'

import type { McpServer } from '@modelcontextprotocol/server'

import { createFileAuditLog, defaultAuditLogPath } from './audit-log.js'
import { createBudgetTracker } from './budget.js'
import { type ConfigError, describeConfig, localTenant, parseConfig, type EnvVars, type LocalConfig } from './config.js'
import { jsonLogger } from './logger.js'
import { createSessionOrderCounter } from './order-count.js'
import { createFileLocks } from './order-lock.js'
import { createConfirmationStore } from './confirmations.js'
import { createServer } from './server.js'
import { createClientFactory } from './steve-client.js'
import type { ToolDeps } from './tools/registry.js'
import { SERVER_VERSION } from './version.js'

export const MIN_NODE_MAJOR = 22

export interface MainIo {
  env: EnvVars
  nodeVersion: string
  stderr: (line: string) => void
  serve: (factory: () => McpServer) => unknown
  /** Command-line arguments after the script name. */
  argv?: readonly string[]
}

export function buildDeps(config: LocalConfig): ToolDeps {
  const auditLogPath = config.auditLogPath ?? defaultAuditLogPath()
  return {
    tenant: localTenant(config),
    createClient: createClientFactory({ logger: jsonLogger, apiOverride: config.apiOverride }),
    budget: createBudgetTracker(),
    orderCount: createSessionOrderCounter(),
    confirmations: createConfirmationStore(),
    writeAudit: createFileAuditLog(auditLogPath),
    // Next to the audit log, so every steve-mcp sharing that log shares the locks.
    locks: createFileLocks(join(dirname(auditLogPath), 'locks')),
  }
}

/** Returns the exit code for a startup failure, 0 once serving. */
export function main(io: MainIo): number {
  if (io.argv?.includes('--version')) {
    // Not serving, so stdout is free for the answer.
    process.stdout.write(`${SERVER_VERSION}\n`)
    return 0
  }
  if (Number.parseInt(io.nodeVersion, 10) < MIN_NODE_MAJOR) {
    io.stderr(`steve-mcp: needs Node.js ${MIN_NODE_MAJOR} or newer (this is ${io.nodeVersion}).`)
    return 1
  }
  let config: LocalConfig
  try {
    config = parseConfig(io.env)
  } catch (err) {
    // parseConfig only throws ConfigError, whose message names variables, never values.
    io.stderr(`steve-mcp: ${(err as ConfigError).message}`)
    return 1
  }
  const deps = buildDeps(config)
  io.stderr(describeConfig(config))
  io.serve(() => createServer(deps))
  return 0
}
