import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SteveLogger } from '@vrsttl/steve-api-client'

import { errorKind, jsonLogger } from '../src/logger.js'

const log = jsonLogger as Required<SteveLogger>

afterEach(() => vi.restoreAllMocks())

describe('jsonLogger', () => {
  it('writes every level to stderr, never stdout (stdout carries MCP messages)', () => {
    const err = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    log.info('a.info', { status: 200 })
    log.warn('a.warn', { attempt: 2 })
    log.error('a.error', new TypeError('secret detail'), { status: 500 })
    expect(out).not.toHaveBeenCalled()
    const lines = err.mock.calls.map(([chunk]) => JSON.parse(String(chunk)))
    expect(lines).toEqual([
      { level: 'info', event: 'a.info', status: 200 },
      { level: 'warn', event: 'a.warn', attempt: 2 },
      { level: 'error', event: 'a.error', errorKind: 'TypeError', status: 500 },
    ])
    expect(err.mock.calls.join('')).not.toContain('secret detail')
  })
})

describe('errorKind', () => {
  it('is the error name, or the type of a non-error', () => {
    expect(errorKind(new RangeError('x'))).toBe('RangeError')
    expect(errorKind('text')).toBe('string')
  })
})
