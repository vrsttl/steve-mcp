/**
 * Locks per order number, so two order writes never send the same number at
 * once: not within one app, and not between two steve-mcp processes on this
 * computer (Claude Desktop and Claude Code, say). The app keeps them in a locks
 * folder next to its audit log (default ~/.steve-mcp/locks).
 *
 * A lock is one file per key, created exclusively (O_EXCL), holding the owner's
 * process id and a random token. It is stale only once that process is gone,
 * however long a running (or suspended) owner holds it; a lock file that cannot
 * be read (left half-written) is stale after the time to live. A stale lock is
 * taken over one contender at a time (under "<lock>.takeover"), which looks
 * again before it removes anything. A release removes the file only while it
 * holds its own token; as only a dead owner's lock is ever taken over, a
 * running owner's file cannot change under it.
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** Frees the lock; safe to call more than once. */
export type ReleaseLock = () => Promise<void>

export interface OrderLocks {
  /** The release, or undefined when someone else holds the key. */
  acquire(key: string): Promise<ReleaseLock | undefined>
}

/** How long a lock file that cannot be read is left alone (a replacement itself takes about 10 seconds). */
export const LOCK_TTL_MS = 10 * 60 * 1000

export interface FileLockOptions {
  ttlMs?: number
  now?: () => number
}

interface LockOwner {
  pid: number
  token: string
}

async function readOwner(path: string): Promise<LockOwner | undefined> {
  try {
    const owner = JSON.parse(await readFile(path, 'utf8')) as Partial<LockOwner>
    return typeof owner.pid === 'number' && typeof owner.token === 'string' ? (owner as LockOwner) : undefined
  } catch {
    return undefined
  }
}

/** Signal 0 only asks whether the process exists; EPERM means it does, under another user. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Creates the file exclusively with its content; false when it exists already. */
async function createExclusive(path: string, content: string): Promise<boolean> {
  let file
  try {
    file = await open(path, 'wx', 0o600)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw err
  }
  try {
    await file.writeFile(content)
  } catch (err) {
    // The file is ours (the exclusive create succeeded): do not leave it half-written.
    await file.close()
    await rm(path, { force: true })
    throw err
  }
  await file.close()
  return true
}

export function createFileLocks(dir: string, opts: FileLockOptions = {}): OrderLocks {
  const ttlMs = opts.ttlMs ?? LOCK_TTL_MS
  const now = opts.now ?? Date.now

  const isStale = async (path: string): Promise<boolean> => {
    const owner = await readOwner(path)
    if (owner !== undefined) return !isRunning(owner.pid)
    // Unreadable: half-written, or gone by now (a missing file counts as stale).
    const info = await stat(path).catch(() => undefined)
    return info === undefined || now() - info.mtimeMs >= ttlMs
  }

  const releaser = (path: string, token: string): ReleaseLock => async () => {
    const owner = await readOwner(path)
    if (owner?.token === token) await rm(path, { force: true })
  }

  return {
    async acquire(key) {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      // Hashed, so any order number makes a safe file name.
      const path = join(dir, `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.lock`)
      const token = randomUUID()
      const content = JSON.stringify({ key, pid: process.pid, token, since: new Date(now()).toISOString() })
      if (await createExclusive(path, content)) return releaser(path, token)
      if (!(await isStale(path))) return undefined
      const takeover = `${path}.takeover`
      if (!(await createExclusive(takeover, content))) {
        // Another contender is taking over; clear its file only if it died doing so.
        if (await isStale(takeover)) await rm(takeover, { force: true })
        return undefined
      }
      try {
        if (await isStale(path)) await rm(path, { force: true })
        return (await createExclusive(path, content)) ? releaser(path, token) : undefined
      } finally {
        await rm(takeover, { force: true })
      }
    },
  }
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
