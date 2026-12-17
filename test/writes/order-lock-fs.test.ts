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

/**
 * Holds the next `count` folder listings. `reached` settles once every one of them has
 * reached the listing; after `open()`, each reads the folder and returns only when all
 * of them have read it, so no contender acts on its listing before the others have listed.
 */
function holdListings(count: number): { reached: Promise<void>; open: () => void } {
  let open!: () => void
  const gate = new Promise<void>((resolve) => {
    open = resolve
  })
  let arrived = 0
  let allArrived!: () => void
  const reached = new Promise<void>((resolve) => {
    allArrived = resolve
  })
  let listed = 0
  let allListed!: () => void
  const read = new Promise<void>((resolve) => {
    allListed = resolve
  })
  for (let i = 0; i < count; i += 1) {
    readdirMock.mockImplementationOnce((async (dir: string) => {
      arrived += 1
      if (arrived === count) allArrived()
      await gate
      const files = await filesIn(dir)
      listed += 1
      if (listed === count) allListed()
      await read
      return files
    }) as unknown as typeof fs.readdir)
  }
  return { reached, open }
}

/** The folder as it is, without going through the mocked listing. */
async function filesIn(dir: string): Promise<string[]> {
  return (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).readdir(dir)
}

async function withGoneHolder(): Promise<string> {
  const dir = await lockDir()
  await fs.mkdir(dir, { recursive: true })
  const { createHash } = await import('node:crypto')
  await fs.writeFile(join(dir, `${createHash('sha256').update('k').digest('hex').slice(0, 32)}.2147483646.gone.lock`), '')
  return dir
}

describe('createFileLocks with two contenders over a gone holder', () => {
  it('lets the first lister win when the second lists after it', async () => {
    const dir = await withGoneHolder()
    const held = holdListings(1)
    const first = createFileLocks(dir).acquire('k')
    // The first has written its file and waits at the listing; the second lists now, sees it and backs off.
    await held.reached
    const second = await createFileLocks(dir).acquire('k')
    held.open()
    const won = [await first, second].filter((r) => r !== undefined)
    expect(second).toBeUndefined()
    expect(won).toHaveLength(1)
    expect(await readdir(dir)).toEqual([expect.stringContaining(`.${process.pid}.`)])
  })

  it('lets neither win when both have written before either lists', async () => {
    const dir = await withGoneHolder()
    const held = holdListings(2)
    const both = [createFileLocks(dir).acquire('k'), createFileLocks(dir).acquire('k')]
    // Both have written their files and wait at the listing; both listings are read before either acts.
    await held.reached
    held.open()
    expect(await Promise.all(both)).toEqual([undefined, undefined])
    expect(await readdir(dir)).toEqual([])
  })

  it('never lets two of many simultaneous contenders hold the key', async () => {
    const dir = await withGoneHolder()
    const results = await Promise.all(Array.from({ length: 20 }, () => createFileLocks(dir).acquire('k')))
    expect(results.filter((r) => r !== undefined).length).toBeLessThanOrEqual(1)
  })
})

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
