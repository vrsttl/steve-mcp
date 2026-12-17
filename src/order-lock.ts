/**
 * Locks per order number, so two order writes never send the same number at
 * once: not within one app, and not between two steve-mcp processes on this
 * computer (Claude Desktop and Claude Code, say). The app keeps them in a locks
 * folder next to its audit log (default ~/.steve-mcp/locks).
 *
 * Each contender writes its own file, named "<key hash>.<pid>.<token>.lock",
 * then lists the files of the key. Files of processes that are gone are
 * removed; if any other file of a running process is left, the contender
 * removes its own file and backs off. Two contenders that write at the same
 * time see each other and both back off; one that writes later sees the
 * holder. A file is only ever removed by its own holder or once its process
 * is gone, and names are unique, so no lock of a running process is ever
 * removed by someone else. A lock is held as long as its process runs,
 * however long that is; to clear one by hand, quit that app or delete its file.
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Frees the lock; safe to call more than once. */
export type ReleaseLock = () => Promise<void>

export interface OrderLocks {
  /** The release, or undefined when someone else holds the key. */
  acquire(key: string): Promise<ReleaseLock | undefined>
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

export function createFileLocks(dir: string): OrderLocks {
  return {
    async acquire(key) {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      // Hashed, so any order number makes a safe file name.
      const hash = createHash('sha256').update(key).digest('hex').slice(0, 32)
      const own = `${hash}.${process.pid}.${randomUUID()}.lock`
      const path = join(dir, own)
      const release: ReleaseLock = () => rm(path, { force: true })
      let busy = false
      try {
        await writeFile(path, JSON.stringify({ key, pid: process.pid, since: new Date().toISOString() }), { flag: 'wx', mode: 0o600 })
        const holder = new RegExp(`^${hash}\\.(\\d+)\\.[^.]+\\.lock$`)
        for (const name of await readdir(dir)) {
          const match = holder.exec(name)
          if (match === null || name === own) continue
          if (isRunning(Number(match[1]))) busy = true
          else await rm(join(dir, name), { force: true })
        }
      } catch (err) {
        await release()
        throw err
      }
      if (!busy) return release
      await release()
      return undefined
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
      // Only the first call frees the key, so a repeated release cannot free a later holder.
      let released = false
      return async () => {
        if (released) return
        released = true
        held.delete(key)
      }
    },
  }
}
