/**
 * Locks per order number, so two order writes never send the same number at
 * once: not within one app, and not between two steve-mcp processes on this
 * computer (Claude Desktop and Claude Code, say). The app keeps them in a locks
 * folder next to its audit log (default ~/.steve-mcp/locks). The file lock is one file per
 * key, created exclusively (O_EXCL); a lock older than the time to live is
 * taken to be left behind by a crashed process and is taken over. A release
 * only removes the file while it still holds its own token.
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Frees the lock; safe to call more than once. */
export type ReleaseLock = () => Promise<void>

export interface OrderLocks {
  /** The release, or undefined when someone else holds the key. */
  acquire(key: string): Promise<ReleaseLock | undefined>
}

/** Far longer than a replacement takes (a cancel, about 10 seconds of read-backs, a create). */
export const LOCK_TTL_MS = 10 * 60 * 1000

export interface FileLockOptions {
  ttlMs?: number
  now?: () => number
}

export function createFileLocks(dir: string, opts: FileLockOptions = {}): OrderLocks {
  const ttlMs = opts.ttlMs ?? LOCK_TTL_MS
  const now = opts.now ?? Date.now
  const acquire = async (key: string): Promise<ReleaseLock | undefined> => {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    // Hashed, so any order number makes a safe file name.
    const path = join(dir, `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.lock`)
    const token = randomUUID()
    try {
      await writeFile(path, JSON.stringify({ key, pid: process.pid, token, since: new Date(now()).toISOString() }), { flag: 'wx', mode: 0o600 })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      // A lock whose age cannot be read (it went away, or is a dangling link) counts as stale.
      const info = await stat(path).catch(() => undefined)
      if (info !== undefined && now() - info.mtimeMs < ttlMs) return undefined
      await rm(path, { force: true })
      return acquire(key)
    }
    return async () => {
      const held = await readFile(path, 'utf8').catch(() => '')
      if (held.includes(token)) await rm(path, { force: true })
    }
  }
  return { acquire }
}

/** Locks within this process only (tests, and runTool without deps). */
export function createMemoryLocks(): OrderLocks {
  const held = new Set<string>()
  return {
    async acquire(key) {
      if (held.has(key)) return undefined
      held.add(key)
      return async () => {
        held.delete(key)
      }
    },
  }
}
