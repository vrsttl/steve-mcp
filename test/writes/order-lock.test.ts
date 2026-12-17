import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it, onTestFinished } from 'vitest'

import { createFileLocks, createMemoryLocks } from '../../src/order-lock.js'

/** A process id no system hands out (above every pid_max), so it is never running. */
const GONE_PID = 2_147_483_646

async function lockDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'steve-mcp-lock-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return join(root, 'locks')
}

function hashOf(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 32)
}

/** A lock file of `pid` for `key`, as another holder would leave it. */
async function holderFile(dir: string, key: string, pid: number): Promise<string> {
  await mkdir(dir, { recursive: true })
  const name = `${hashOf(key)}.${pid}.${randomUUID()}.lock`
  await writeFile(join(dir, name), JSON.stringify({ key, pid }))
  return name
}

describe('createFileLocks', () => {
  it('creates the folder (0700) and one 0600 file per holder, refuses a held key and frees it on release', async () => {
    const dir = await lockDir()
    const locks = createFileLocks(dir)
    const release = await locks.acquire('order:sandbox:SHOP:A-1')
    expect(release).toBeTypeOf('function')
    expect((await stat(dir)).mode & 0o777).toBe(0o700)
    const files = await readdir(dir)
    expect(files).toEqual([expect.stringMatching(new RegExp(`^${hashOf('order:sandbox:SHOP:A-1')}\\.${process.pid}\\.[0-9a-f-]{36}\\.lock$`))])
    expect((await stat(join(dir, files[0]))).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await readFile(join(dir, files[0]), 'utf8'))).toMatchObject({ key: 'order:sandbox:SHOP:A-1', pid: process.pid })
    // A second store on the same folder backs off and leaves no file of its own.
    expect(await createFileLocks(dir).acquire('order:sandbox:SHOP:A-1')).toBeUndefined()
    expect(await readdir(dir)).toEqual(files)
    expect(await locks.acquire('order:sandbox:SHOP:A-2')).toBeTypeOf('function')
    await release!()
    await release!()
    expect(await readdir(dir)).toHaveLength(1)
    expect(await locks.acquire('order:sandbox:SHOP:A-1')).toBeTypeOf('function')
  })

  it('never takes a key from a running process, however old its file', async () => {
    const dir = await lockDir()
    const name = await holderFile(dir, 'k', process.pid)
    const past = new Date(Date.now() - 24 * 60 * 60 * 1000)
    await utimes(join(dir, name), past, past)
    expect(await createFileLocks(dir).acquire('k')).toBeUndefined()
    expect(await readdir(dir)).toEqual([name])
  })

  it('counts a process it may not signal (another user) as running', async () => {
    const dir = await lockDir()
    const name = await holderFile(dir, 'k', 1)
    expect(await createFileLocks(dir).acquire('k')).toBeUndefined()
    expect(await readdir(dir)).toEqual([name])
  })

  it('removes the files of processes that are gone and takes the key', async () => {
    const dir = await lockDir()
    await holderFile(dir, 'k', GONE_PID)
    await holderFile(dir, 'k', GONE_PID)
    const release = await createFileLocks(dir).acquire('k')
    expect(release).toBeTypeOf('function')
    expect(await readdir(dir)).toEqual([expect.stringContaining(`.${process.pid}.`)])
    await release!()
    expect(await readdir(dir)).toEqual([])
  })

  it('leaves the files of other keys and files that are not locks alone', async () => {
    const dir = await lockDir()
    const other = await holderFile(dir, 'other', GONE_PID)
    await writeFile(join(dir, `${hashOf('k')}.notes.txt`), 'x')
    await writeFile(join(dir, `${hashOf('k')}.abc.def.lock`), 'x')
    const release = await createFileLocks(dir).acquire('k')
    expect(release).toBeTypeOf('function')
    await release!()
    expect((await readdir(dir)).sort()).toEqual([other, `${hashOf('k')}.abc.def.lock`, `${hashOf('k')}.notes.txt`].sort())
  })

  it('does not fail a release whose file was removed by hand', async () => {
    const dir = await lockDir()
    const release = await createFileLocks(dir).acquire('k')
    await rm(dir, { recursive: true })
    await expect(release!()).resolves.toBeUndefined()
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

  it('ignores a repeated release once the key was taken again', async () => {
    const locks = createMemoryLocks()
    const first = await locks.acquire('k')
    await first!()
    expect(await locks.acquire('k')).toBeTypeOf('function')
    await first!()
    expect(await locks.acquire('k')).toBeUndefined()
  })
})
