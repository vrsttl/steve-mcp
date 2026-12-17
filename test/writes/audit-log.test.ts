import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createFileAuditLog, defaultAuditLogPath, noopWriteAudit, type WriteAuditEntry } from '../../src/audit-log.js'

const entry: WriteAuditEntry = {
  ts: '2026-12-17T10:00:00.000Z',
  env: 'sandbox',
  tool: 'product_set_min_stock',
  target: 'p-1',
  confirmationId: 'a'.repeat(64),
  outcome: 'ok',
}

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'steve-mcp-audit-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const posixModes = process.platform !== 'win32'

describe('createFileAuditLog', () => {
  it('creates the folder and a 0600 file and appends one JSON line per entry', async () => {
    const path = join(dir, 'nested', 'audit.jsonl')
    const log = createFileAuditLog(path)
    await log(entry)
    await log({ ...entry, outcome: 'rejected', httpStatus: 409, steveErrorCodes: ['X'] })
    const lines = (await readFile(path, 'utf8')).trimEnd().split('\n').map((line) => JSON.parse(line))
    expect(lines).toEqual([entry, { ...entry, outcome: 'rejected', httpStatus: 409, steveErrorCodes: ['X'] }])
    if (posixModes) {
      expect((await stat(path)).mode & 0o777).toBe(0o600)
      expect((await stat(join(dir, 'nested'))).mode & 0o777).toBe(0o700)
    }
  })

  // Windows has no owner/group/other permission bits, so Node reports other modes there.
  it.skipIf(!posixModes)('tightens an existing file to 0600', async () => {
    const path = join(dir, 'audit.jsonl')
    await writeFile(path, '')
    await chmod(path, 0o644)
    await createFileAuditLog(path)(entry)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  })

  it('reports a failed write on stderr without throwing', async () => {
    const blocker = join(dir, 'file')
    await writeFile(blocker, '')
    const warnings: string[] = []
    await createFileAuditLog(join(blocker, 'audit.jsonl'), (line) => warnings.push(line))(entry)
    expect(warnings).toHaveLength(1)
    expect(JSON.parse(warnings[0])).toEqual({ level: 'warn', event: 'audit.write_failed', errorKind: 'Error' })
  })

  it('warns on stderr by default', async () => {
    const blocker = join(dir, 'file')
    await writeFile(blocker, '')
    await expect(createFileAuditLog(join(blocker, 'audit.jsonl'))(entry)).resolves.toBeUndefined()
  })
})

describe('defaultAuditLogPath', () => {
  it('lives in ~/.steve-mcp', () => {
    expect(defaultAuditLogPath('/home/op')).toBe(join('/home/op', '.steve-mcp', 'audit.jsonl'))
    expect(defaultAuditLogPath()).toMatch(/\.steve-mcp[/\\]audit\.jsonl$/)
  })
})

describe('noopWriteAudit', () => {
  it('does nothing', async () => {
    await expect(noopWriteAudit(entry)).resolves.toBeUndefined()
  })
})
