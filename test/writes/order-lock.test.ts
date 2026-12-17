import { chmod, mkdtemp, readFile, readdir, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { LOCK_TTL_MS, createFileLocks, createMemoryLocks, defaultLockDir } from '../../src/order-lock.js'

async function lockDir(): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), 'steve-mcp-lock-')), 'locks')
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

  it('takes over a lock older than the time to live, and never deletes a lock that is no longer its own', async () => {
    const dir = await lockDir()
    const stale = createFileLocks(dir)
    const old = await stale.acquire('k')
    const [file] = await readdir(dir)
    const past = new Date(Date.now() - LOCK_TTL_MS - 60_000)
    await utimes(join(dir, file), past, past)
    const fresh = await createFileLocks(dir).acquire('k')
    expect(fresh).toBeTypeOf('function')
    // The crashed holder comes back late: its release leaves the new lock alone.
    await old!()
    expect(await readdir(dir)).toEqual([file])
    expect(await createFileLocks(dir).acquire('k')).toBeUndefined()
    await fresh!()
    expect(await readdir(dir)).toEqual([])
  })

  it('uses the given clock and time to live', async () => {
    const dir = await lockDir()
    let now = Date.now()
    const locks = createFileLocks(dir, { ttlMs: 1000, now: () => now })
    expect(await locks.acquire('k')).toBeTypeOf('function')
    expect(await locks.acquire('k')).toBeUndefined()
    now += 5000
    expect(await locks.acquire('k')).toBeTypeOf('function')
  })

  it('takes over a lock file it cannot read the age of', async () => {
    const dir = await lockDir()
    const locks = createFileLocks(dir)
    const release = await locks.acquire('k')
    const [file] = await readdir(dir)
    await release!()
    // A dangling link: creating the file fails, reading its age fails too.
    await symlink(join(dir, 'gone'), join(dir, file))
    expect(await locks.acquire('k')).toBeTypeOf('function')
  })

  it('passes on any other file error', async () => {
    const dir = await lockDir()
    await createFileLocks(dir).acquire('first')
    await chmod(dir, 0o500)
    try {
      await expect(createFileLocks(dir).acquire('second')).rejects.toMatchObject({ code: 'EACCES' })
    } finally {
      await chmod(dir, 0o700)
    }
    const notADir = join(await mkdtemp(join(tmpdir(), 'steve-mcp-lock-')), 'file')
    await writeFile(notADir, '')
    await expect(createFileLocks(notADir).acquire('k')).rejects.toThrow()
  })

  it('lives in ~/.steve-mcp/locks', () => {
    expect(defaultLockDir('/home/op')).toBe(join('/home/op', '.steve-mcp', 'locks'))
    expect(defaultLockDir()).toMatch(/\.steve-mcp[/\\]locks$/)
    expect(LOCK_TTL_MS).toBe(10 * 60 * 1000)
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
