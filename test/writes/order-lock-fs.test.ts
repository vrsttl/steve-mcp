import * as fs from 'node:fs/promises'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createFileLocks } from '../../src/order-lock.js'

// File errors that do not depend on the runner's privileges are injected here.
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, open: vi.fn(real.open) }
})

const open = vi.mocked(fs.open)

afterEach(() => {
  open.mockReset()
})

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

describe('createFileLocks file errors', () => {
  it('passes on an error other than an existing lock', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'steve-mcp-lock-')), 'locks')
    open.mockRejectedValueOnce(errno('EACCES'))
    await expect(createFileLocks(dir).acquire('k')).rejects.toMatchObject({ code: 'EACCES' })
  })

  it('removes the file it created when writing the owner fails, and passes the error on', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'steve-mcp-lock-')), 'locks')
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
})
