import { afterEach, describe, expect, it, vi } from 'vitest'

const main = vi.fn()
const serveStdio = vi.fn()

vi.mock('../src/main.js', () => ({ main }))
vi.mock('@modelcontextprotocol/server/stdio', () => ({ serveStdio }))

afterEach(() => {
  vi.resetModules()
  process.exitCode = undefined
})

describe('cli', () => {
  it('runs main with the process environment, stderr and the stdio server', async () => {
    main.mockReturnValue(0)
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    await import('../src/cli.js')
    const [io] = main.mock.calls[0]
    expect(io).toMatchObject({ env: process.env, nodeVersion: process.versions.node, serve: serveStdio, argv: process.argv.slice(2) })
    io.stderr('hello')
    expect(write).toHaveBeenCalledWith('hello\n')
    expect(process.exitCode).toBeUndefined()
    write.mockRestore()
  })

  it('sets the exit code when main fails', async () => {
    main.mockReturnValue(1)
    await import('../src/cli.js')
    expect(process.exitCode).toBe(1)
  })
})
