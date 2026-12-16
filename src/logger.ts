/**
 * Structured JSON logs on stderr. stdout carries the MCP messages, so nothing
 * else may be written there. The Steve client only passes event names, error
 * kinds and statuses (never bodies, credentials or tokens).
 */

import type { SteveLogger } from '@vrsttl/steve-api-client'

export function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : typeof error
}

function write(line: Record<string, unknown>): void {
  process.stderr.write(`${JSON.stringify(line)}\n`)
}

export const jsonLogger: SteveLogger = {
  info: (event, fields) => write({ level: 'info', event, ...fields }),
  warn: (event, fields) => write({ level: 'warn', event, ...fields }),
  error: (event, error, fields) => write({ level: 'error', event, errorKind: errorKind(error), ...fields }),
}
