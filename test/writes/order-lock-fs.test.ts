import * as fs from 'node:fs/promises'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { createFileLocks } from '../../src/order-lock.js'

// File errors that do not depend on the runner's privileges are injected here.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, open: vi.fn(real.open), readFile: vi.fn(real.readFile), lstat: vi.fn(real.lstat), rename: vi.fn(real.rename) }
})

const open = vi.mocked(fs.open)
const readFile = vi.mocked(fs.readFile)
const lstat = vi.mocked(fs.lstat)
const rename = vi.mocked(fs.rename)

afterEach(() => {
  for (const mock of [open, readFile, lstat, rename]) mock.mockReset()
})

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

async function lockDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'steve-mcp-lock-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return join(root, 'locks')
}

/** A folder holding one lock for "k" whose owner is gone, so the next acquire looks at it. */
async function withStaleLock(): Promise<string> {
  const dir = await lockDir()
  const release = await createFileLocks(dir).acquire('k')
  const [file] = await readdir(dir)
  await release!()
  await writeFile(join(dir, file), JSON.stringify({ key: 'k', pid: 2_147_483_646, token: 'dead' }))
  return dir
}

describe('createFileLocks file errors', () => {
  it('passes on an error other than an existing lock', async () => {
    const dir = await lockDir()
    open.mockRejectedValueOnce(errno('EACCES'))
    await expect(createFileLocks(dir).acquire('k')).rejects.toMatchObject({ code: 'EACCES' })
  })

  it('removes the file it created when writing the owner fails, and passes the error on', async () => {
    const dir = await lockDir()
    const realOpen = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).open
    open.mockImplementationOnce(async (...args: Parameters<typeof realOpen>) => {
      const handle = await realOpen(...args)
      handle.writeFile = async () => {
        throw errno('ENOSPC')
      }
      return handle
    })
    await expect(createFileLocks(dir).acquire('k')).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(await readdir(dir)).toEqual([])
  })

  it('never takes a lock it cannot read or look at for stale: the error is passed on', async () => {
    const dir = await withStaleLock()
    readFile.mockRejectedValueOnce(errno('EIO'))
    await expect(createFileLocks(dir).acquire('k')).rejects.toMatchObject({ code: 'EIO' })
    lstat.mockRejectedValueOnce(errno('EIO'))
    await expect(createFileLocks(dir).acquire('k')).rejects.toMatchObject({ code: 'EIO' })
    rename.mockRejectedValueOnce(errno('EPERM'))
    await expect(createFileLocks(dir).acquire('k')).rejects.toMatchObject({ code: 'EPERM' })
    expect(await createFileLocks(dir).acquire('k')).toBeTypeOf('function')
  })

  it('treats a lock that is gone when it looks as stale, then looks again', async () => {
    const dir = await withStaleLock()
    const [file] = await readdir(dir)
    await writeFile(join(dir, file), JSON.stringify({ key: 'k', pid: process.pid, token: 'live' }))
    lstat.mockRejectedValueOnce(errno('ENOENT'))
    // The look inside the takeover finds the live lock and leaves it.
    expect(await createFileLocks(dir).acquire('k')).toBeUndefined()
    expect(await readdir(dir)).toEqual([file])
  })
})
