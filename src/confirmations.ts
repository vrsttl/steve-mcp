/**
 * Preview and confirm for write tools. A preview stores the exact payload it
 * checked under a confirmation id (SHA-256 of tool, environment and the
 * canonical payload) for 10 minutes; a confirm runs that stored payload once.
 * Kept in memory only: a restart forgets every pending confirmation.
 */

import { createHash } from 'node:crypto'

import type { SteveEnv } from '@vrsttl/steve-api-client'

import { ToolError } from './errors.js'

export const CONFIRMATION_TTL_MS = 10 * 60 * 1000
/** Used and expired entries stay this long, so a late confirm gets a precise answer. */
export const CONFIRMATION_KEEP_MS = 60 * 60 * 1000

export interface PendingWrite {
  id: string
  tool: string
  env: SteveEnv
  /** The record the write changes (product number, delivery number, draft id). */
  target: string
  /** Exactly what the confirm sends to Steve. */
  payload: unknown
  /** What the preview saw (for example the value before), not part of the id. */
  context: Record<string, unknown>
  expiresAt: number
}

export type NewPendingWrite = Omit<PendingWrite, 'id' | 'expiresAt'>

export interface ConfirmationStore {
  /** Store a preview; a new preview of the same payload starts a fresh 10 minutes. */
  save(write: NewPendingWrite): PendingWrite
  /** Hand out a stored write once; anything else throws `confirmation_invalid`. */
  take(id: string, tool: string, env: SteveEnv): PendingWrite
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => [key, sorted(record[key])]),
    )
  }
  return value
}

/** JSON with object keys sorted at every level, so equal payloads give equal text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sorted(value))
}

export function confirmationId(tool: string, env: SteveEnv, payload: unknown): string {
  return createHash('sha256').update(canonicalJson({ tool, env, payload })).digest('hex')
}

const AGAIN = 'Run the preview again to get a new confirmation_id.'

export function createConfirmationStore(now: () => number = Date.now): ConfirmationStore {
  const entries = new Map<string, { write: PendingWrite; used: boolean }>()
  const prune = (at: number) => {
    for (const [id, entry] of entries) {
      if (at > entry.write.expiresAt + CONFIRMATION_KEEP_MS) entries.delete(id)
    }
  }

  return {
    save(write) {
      const at = now()
      prune(at)
      const stored: PendingWrite = {
        ...write,
        id: confirmationId(write.tool, write.env, write.payload),
        expiresAt: at + CONFIRMATION_TTL_MS,
      }
      entries.set(stored.id, { write: stored, used: false })
      return stored
    },
    take(id, tool, env) {
      const at = now()
      prune(at)
      const entry = entries.get(id)
      if (!entry) {
        throwInvalid(
          'unknown',
          `This confirmation_id is not known. Confirmations last 10 minutes and are forgotten when the app restarts. ${AGAIN}`,
        )
      }
      const { write } = entry
      if (write.tool !== tool) {
        throwInvalid('wrong_tool', `This confirmation_id belongs to ${write.tool}. Confirm it with that tool.`)
      }
      if (write.env !== env) {
        throwInvalid(
          'wrong_env',
          `This confirmation_id was previewed for ${write.env}, not ${env}. Confirm it with env "${write.env}", or run the preview for ${env}.`,
        )
      }
      if (entry.used) throwInvalid('used', `This confirmation_id was already used; each one runs once. ${AGAIN}`)
      if (at > write.expiresAt) throwInvalid('expired', `This confirmation_id expired after 10 minutes. ${AGAIN}`)
      entry.used = true
      return write
    },
  }
}

function throwInvalid(reason: string, message: string): never {
  throw new ToolError('confirmation_invalid', message, { details: { reason } })
}
