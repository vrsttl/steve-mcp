/**
 * Local audit log of confirmed writes: one JSON line per confirm attempt in
 * ~/.steve-mcp/audit.jsonl (or STEVE_MCP_AUDIT_LOG), file mode 0600. An entry
 * holds references only (tool, environment, the record changed, the
 * confirmation id, the outcome and Steve's error codes): never credentials,
 * tokens, payloads or addresses.
 */

import { mkdir, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import type { SteveEnv } from '@vrsttl/steve-api-client'

import { errorKind } from './logger.js'

export type WriteOutcome = 'ok' | 'rejected' | 'outcome_unknown' | 'failed' | 'partial' | 'confirmation_invalid'

export interface WriteAuditEntry {
  ts: string
  env: SteveEnv
  tool: string
  /** Product number, inbound delivery number, draft id or order number; "(unknown)" when the confirmation was not found. */
  target: string
  confirmationId: string
  /** For a write of several Steve calls (order_replace): which step this line is about. */
  step?: string
  outcome: WriteOutcome
  /** Our error code when the write did not go through. */
  errorCode?: string
  httpStatus?: number
  /** Steve's `errors[].code` values, never its messages. */
  steveErrorCodes?: string[]
}

export type WriteAuditSink = (entry: WriteAuditEntry) => Promise<void>

export const noopWriteAudit: WriteAuditSink = async () => undefined

export function defaultAuditLogPath(home: string = homedir()): string {
  return join(home, '.steve-mcp', 'audit.jsonl')
}

/**
 * Appends to `path`, creating its folder (0700) and the file (0600). A failed
 * write is reported on stderr (error kind only) and never fails the tool.
 */
export function createFileAuditLog(
  path: string,
  warn: (line: string) => void = (line) => process.stderr.write(`${line}\n`),
): WriteAuditSink {
  return async (entry) => {
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      const file = await open(path, 'a', 0o600)
      try {
        // The mode given to open only applies to a new file, so tighten an existing one before writing.
        await file.chmod(0o600)
        await file.appendFile(`${JSON.stringify(entry)}\n`)
      } finally {
        await file.close()
      }
    } catch (err) {
      warn(JSON.stringify({ level: 'warn', event: 'audit.write_failed', errorKind: errorKind(err) }))
    }
  }
}
