import * as fs from 'node:fs/promises'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { createFileLocks } from '../../src/order-lock.js'

// File errors that do not depend on the runner's privileges are injected here.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, writeFile: vi.fn(real.writeFile), readdir: vi.fn(real.readdir), rm: vi.fn(real.rm) }
})

const writeFile = vi.mocked(fs.writeFile)
const readdirMock = vi.mocked(fs.readdir)
const rmMock = vi.mocked(fs.rm)

afterEach(() => {
  for (const mock of [writeFile, readdirMock, rmMock]) mock.mockReset()
})

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

async function lockDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'steve-mcp-lock-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return join(root, 'locks')
}

describe('createFileLocks file errors', () => {
  it('removes its own file when writing it fails, and passes the error on', async () => {
    const dir = await lockDir()
    writeFile.mockRejectedValueOnce(errno('ENOSPC'))
    await expect(createFileLocks(dir).acquire('k')).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(await readdir(dir)).toEqual([])
  })

  it('removes its own file when the folder cannot be listed, and passes the error on', async () => {
    const dir = await lockDir()
    readdirMock.mockRejectedValueOnce(errno('EIO'))
    await expect(createFileLocks(dir).acquire('k')).rejects.toMatchObject({ code: 'EIO' })
    expect(await readdir(dir)).toEqual([])
  })

  it('removes its own file when a file of a gone process cannot be removed, and passes the error on', async () => {
    const dir = await lockDir()
    await fs.mkdir(dir, { recursive: true })
    const { createHash } = await import('node:crypto')
    const dead = `${createHash('sha256').update('k').digest('hex').slice(0, 32)}.2147483646.dead.lock`
    await fs.writeFile(join(dir, dead), '')
    rmMock.mockRejectedValueOnce(errno('EPERM'))
    await expect(createFileLocks(dir).acquire('k')).rejects.toMatchObject({ code: 'EPERM' })
    expect(await readdir(dir)).toEqual([dead])
  })
})
