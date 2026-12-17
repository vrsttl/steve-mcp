import { rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it, onTestFinished } from 'vitest'

import { LOCK_TTL_MS, createFileLocks, createMemoryLocks } from '../../src/order-lock.js'

/** A process id no system hands out (above every pid_max), so it is never running. */
const GONE_PID = 2_147_483_646

async function lockDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'steve-mcp-lock-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return join(root, 'locks')
}

/** Take `key` once to learn its file, then free it; returns the file's path. */
async function lockPath(dir: string, key: string): Promise<string> {
  const release = await createFileLocks(dir).acquire(key)
  const [file] = (await readdir(dir)).filter((name) => name.endsWith('.lock'))
  await release!()
  return join(dir, file)
}

async function setOwner(path: string, pid: number): Promise<void> {
  const body = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify({ ...body, pid }))
}

describe('createFileLocks', () => {
  it('creates the folder (0700) and one 0600 file per key, refuses a held key and frees it on release', async () => {
    const dir = await lockDir()
    const locks = createFileLocks(dir)
    const release = await locks.acquire('order:sandbox:SHOP:A-1')
    expect(release).toBeTypeOf('function')
    expect((await stat(dir)).mode & 0o777).toBe(0o700)
    const files = await readdir(dir)
    expect(files).toHaveLength(1)
    expect(files[0]).toMatch(/^[0-9a-f]{32}\.lock$/)
    expect((await stat(join(dir, files[0]))).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await readFile(join(dir, files[0]), 'utf8'))).toMatchObject({ key: 'order:sandbox:SHOP:A-1', pid: process.pid })
    expect(await createFileLocks(dir).acquire('order:sandbox:SHOP:A-1')).toBeUndefined()
    expect(await locks.acquire('order:sandbox:SHOP:A-2')).toBeTypeOf('function')
    await release!()
    await release!()
    expect(await readdir(dir)).toHaveLength(1)
    expect(await locks.acquire('order:sandbox:SHOP:A-1')).toBeTypeOf('function')
  })

  it('never takes over a lock whose process is still running, however old', async () => {
    const dir = await lockDir()
    const held = await createFileLocks(dir).acquire('k')
    const [file] = await readdir(dir)
    const past = new Date(Date.now() - 10 * LOCK_TTL_MS)
    await utimes(join(dir, file), past, past)
    expect(await createFileLocks(dir).acquire('k')).toBeUndefined()
    await held!()
  })

  it('takes over a lock whose process is gone, and a late release leaves the new lock alone', async () => {
    const dir = await lockDir()
    const old = await createFileLocks(dir).acquire('k')
    const [file] = await readdir(dir)
    await setOwner(join(dir, file), GONE_PID)
    const fresh = await createFileLocks(dir).acquire('k')
    expect(fresh).toBeTypeOf('function')
    expect(JSON.parse(await readFile(join(dir, file), 'utf8')).pid).toBe(process.pid)
    await old!()
    expect(await readdir(dir)).toEqual([file])
    await fresh!()
    expect(await readdir(dir)).toEqual([])
  })

  it('waits the time to live before taking over a lock file it cannot read', async () => {
    const dir = await lockDir()
    const path = await lockPath(dir, 'k')
    await writeFile(path, 'half written')
    let now = Date.now()
    const locks = createFileLocks(dir, { ttlMs: 1000, now: () => now })
    expect(await locks.acquire('k')).toBeUndefined()
    now += 5000
    expect(await locks.acquire('k')).toBeTypeOf('function')
    expect(LOCK_TTL_MS).toBe(10 * 60 * 1000)
  })

  it('takes over a lock file that is gone by the time it looks', async () => {
    const dir = await lockDir()
    const path = await lockPath(dir, 'k')
    // A dangling link: the exclusive create fails, reading it fails too.
    await symlink(join(dir, 'gone'), path)
    expect(await createFileLocks(dir).acquire('k')).toBeTypeOf('function')
  })

  it('takes over one at a time: a running takeover makes the others wait, a dead one is cleared', async () => {
    const dir = await lockDir()
    const path = await lockPath(dir, 'k')
    await writeFile(path, JSON.stringify({ key: 'k', pid: GONE_PID, token: 'dead' }))
    await writeFile(`${path}.takeover`, JSON.stringify({ key: 'k', pid: process.pid, token: 'busy' }))
    expect(await createFileLocks(dir).acquire('k')).toBeUndefined()
    expect(await readdir(dir)).toHaveLength(2)
    await setOwner(`${path}.takeover`, GONE_PID)
    expect(await createFileLocks(dir).acquire('k')).toBeUndefined()
    expect(await readdir(dir)).toHaveLength(1)
    expect(await createFileLocks(dir).acquire('k')).toBeTypeOf('function')
    expect(await readdir(dir)).toHaveLength(1)
  })

  it('looks again inside the takeover and backs off when the lock is no longer stale', async () => {
    const dir = await lockDir()
    const path = await lockPath(dir, 'k')
    // Valid JSON without an owner reads like a half-written file.
    await writeFile(path, '{"key":"k"}')
    const start = Date.now()
    // since, the first look (stale), the look inside the takeover (fresh again).
    const clock = [start, start + 2 * LOCK_TTL_MS, start]
    const locks = createFileLocks(dir, { now: () => clock.shift() ?? start })
    expect(await locks.acquire('k')).toBeUndefined()
    expect(await readFile(path, 'utf8')).toBe('{"key":"k"}')
    expect(await readdir(dir)).toHaveLength(1)
  })

  it('puts back a lock that took the place of the stale one before it was moved aside', async () => {
    const dir = await lockDir()
    const path = await lockPath(dir, 'k')
    await writeFile(path, 'half written')
    const later = Date.now() + 2 * LOCK_TTL_MS
    let calls = 0
    // since, the first look, the look inside the takeover: there a live lock replaces the stale file.
    const locks = createFileLocks(dir, {
      now: () => {
        calls += 1
        if (calls === 3) {
          rmSync(path)
          writeFileSync(path, JSON.stringify({ key: 'k', pid: process.pid, token: 'newer' }))
        }
        return calls === 1 ? Date.now() : later
      },
    })
    expect(await locks.acquire('k')).toBeUndefined()
    expect(JSON.parse(await readFile(path, 'utf8')).token).toBe('newer')
    expect(await readdir(dir)).toHaveLength(1)
  })

  it('goes on when the stale lock is gone by the time it is moved aside', async () => {
    const dir = await lockDir()
    const path = await lockPath(dir, 'k')
    await writeFile(path, 'half written')
    const later = Date.now() + 2 * LOCK_TTL_MS
    let calls = 0
    const locks = createFileLocks(dir, {
      now: () => {
        calls += 1
        if (calls === 3) rmSync(path)
        return calls === 1 ? Date.now() : later
      },
    })
    expect(await locks.acquire('k')).toBeTypeOf('function')
    expect(await readdir(dir)).toHaveLength(1)
  })

  it('backs off when another lock is created right after the stale one was cleared', async () => {
    const dir = await lockDir()
    const path = await lockPath(dir, 'k')
    await writeFile(path, 'half written')
    const later = Date.now() + 2 * LOCK_TTL_MS
    let calls = 0
    // since, the first look, the look inside the takeover, the look at the moved file: then another lock appears.
    const locks = createFileLocks(dir, {
      now: () => {
        calls += 1
        if (calls === 4) writeFileSync(path, JSON.stringify({ key: 'k', pid: process.pid, token: 'other' }))
        return calls === 1 ? Date.now() : later
      },
    })
    expect(await locks.acquire('k')).toBeUndefined()
    expect(JSON.parse(await readFile(path, 'utf8')).token).toBe('other')
    expect(await readdir(dir)).toHaveLength(1)
  })

  it('passes on a folder it cannot create', async () => {
    const notADir = join(await lockDir(), 'file')
    await mkdir(join(notADir, '..'), { recursive: true })
    await writeFile(notADir, '')
    await expect(createFileLocks(notADir).acquire('k')).rejects.toThrow()
  })
})

describe('createMemoryLocks', () => {
  it('refuses a held key until it is released', async () => {
    const locks = createMemoryLocks()
    const release = await locks.acquire('k')
    expect(await locks.acquire('k')).toBeUndefined()
    expect(await locks.acquire('other')).toBeTypeOf('function')
    await release!()
    expect(await locks.acquire('k')).toBeTypeOf('function')
  })
})
