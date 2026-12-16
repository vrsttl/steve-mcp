/**
 * Structured JSON logs for Workers Logs. The Steve client only passes event
 * names, error kinds and statuses (never bodies, credentials or tokens).
 */

import type { SteveLogger } from '@vrsttl/steve-api-client'

export function errorKind(error: unknown): string {
  return error instanceof Error ? error.name : typeof error
}

export const jsonLogger: SteveLogger = {
  info: (event, fields) => console.log(JSON.stringify({ level: 'info', event, ...fields })),
  warn: (event, fields) => console.warn(JSON.stringify({ level: 'warn', event, ...fields })),
  error: (event, error, fields) =>
    console.error(JSON.stringify({ level: 'error', event, errorKind: errorKind(error), ...fields })),
}
