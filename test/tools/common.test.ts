import { SteveValidationError } from '@vrsttl/steve-api-client'
import { describe, expect, it } from 'vitest'

import {
  compact,
  dateField,
  decodeCursor,
  encodeCursor,
  fetchPage,
  notFoundAsUndefined,
  requireData,
  steveTimestamp,
  sum,
  toBase64,
  toDateTime,
} from '../../src/tools/common.js'
import { isFileResult } from '../../src/tools/define.js'

describe('helpers', () => {
  it('dateField takes real calendar dates only', () => {
    const field = dateField('A date.')
    for (const ok of ['2099-02-28', '2096-02-29', '2026-12-31']) expect(field.safeParse(ok).success, ok).toBe(true)
    for (const bad of ['2099-02-29', '2026-13-01', '2026-04-31', '2026-00-10', '0099-01-01', '2026-1-01']) {
      expect(field.safeParse(bad).success, bad).toBe(false)
    }
    expect(field.safeParse('2099-02-29').error?.issues.map((i) => i.message)).toEqual(['Use a real calendar date, for example 2026-02-28.'])
  })

  it('toDateTime writes the one shape Steve accepts (Y-m-d\\TH:i:sP)', () => {
    expect(toDateTime(undefined, false)).toBeUndefined()
    expect(toDateTime('2026-12-01', false)).toBe('2026-12-01T00:00:00+00:00')
    expect(toDateTime('2026-12-01', true)).toBe('2026-12-01T23:59:59+00:00')
    expect(toDateTime('2026-12-01T05:00:00Z', true)).toBe('2026-12-01T05:00:00+00:00')
    expect(toDateTime('2026-12-01T05:00:00.250Z', false)).toBe('2026-12-01T05:00:00+00:00')
    expect(toDateTime('2026-12-01T05:00+01:00', false)).toBe('2026-12-01T05:00:00+01:00')
    expect(toDateTime('2026-12-01T05:00:07-05:00', false)).toBe('2026-12-01T05:00:07-05:00')
    // Not a date-time the input schema lets through: left as is for Steve to judge.
    expect(toDateTime('yesterday', false)).toBe('yesterday')
  })

  it('steveTimestamp writes an instant as a UTC date-time with +00:00', () => {
    expect(steveTimestamp(Date.UTC(2026, 11, 2, 9, 5, 7, 999))).toBe('2026-12-02T09:05:07+00:00')
  })

  it('compact drops empty values but keeps zero and false', () => {
    expect(compact({ a: undefined, b: null, c: '', d: [], e: {}, f: 0, g: false, h: [1], i: { x: 1 } })).toEqual({
      f: 0,
      g: false,
      h: [1],
      i: { x: 1 },
    })
  })

  it('sum treats missing values as zero', () => {
    expect(sum([1, undefined, null, 2])).toBe(3)
  })

  it('requireData rejects an empty body', () => {
    expect(requireData({ a: 1 })).toEqual({ a: 1 })
    expect(() => requireData(undefined)).toThrow(expect.objectContaining({ code: 'steve_unexpected_response' }))
  })

  it('notFoundAsUndefined only swallows not_found', async () => {
    expect(await notFoundAsUndefined(async () => 1)).toBe(1)
    const notFound = new SteveValidationError('x', { reason: 'not_found' })
    expect(await notFoundAsUndefined(async () => Promise.reject(notFound))).toBeUndefined()
    const other = new SteveValidationError('x', { reason: 'steve_4xx' })
    await expect(notFoundAsUndefined(async () => Promise.reject(other))).rejects.toBe(other)
  })

  it('toBase64 encodes more than one chunk', () => {
    const bytes = new Uint8Array(0x8000 + 3).fill(65)
    expect(toBase64(bytes)).toBe(btoa('A'.repeat(0x8000 + 3)))
  })

  it('isFileResult recognises a file answer', () => {
    expect(isFileResult({ file: { name: 'a.pdf', mimeType: 'application/pdf', base64: 'AA==', sizeBytes: 1 } })).toBe(true)
    expect(isFileResult({ file: { name: 'a.pdf', base64: 'AA==' } })).toBe(false)
    expect(isFileResult({ file: { mimeType: 'x', base64: 'AA==' } })).toBe(false)
    expect(isFileResult({})).toBe(false)
    expect(isFileResult(null)).toBe(false)
    expect(isFileResult('text')).toBe(false)
  })
})

describe('cursor', () => {
  it('round-trips without padding or unsafe characters', () => {
    const cursor = encodeCursor({ page: 1234, pageSize: 99 })
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(decodeCursor(cursor)).toEqual({ page: 1234, pageSize: 99 })
  })

  it('rejects anything it did not produce', () => {
    const bad = [
      '%%%',
      btoa('not json'),
      btoa('null'),
      btoa(JSON.stringify({ p: 0, s: 10 })),
      btoa(JSON.stringify({ p: 1, s: 101 })),
      btoa(JSON.stringify({ p: 1.5, s: 10 })),
      btoa(JSON.stringify({ p: '1', s: 10 })),
    ]
    for (const cursor of bad) {
      expect(() => decodeCursor(cursor)).toThrow(expect.objectContaining({ code: 'invalid_input' }))
    }
  })
})

describe('fetchPage', () => {
  const ok = (rows: unknown[]) => async () => ({ data: { data: rows }, response: new Response(null, { status: 200 }) })

  it('rethrows errors other than not found', async () => {
    const err = new SteveValidationError('x', { reason: 'steve_4xx' })
    await expect(fetchPage({ limit: 5 }, async () => Promise.reject(err))).rejects.toBe(err)
  })

  it('sets next only on a full page', async () => {
    expect((await fetchPage({ limit: 2 }, ok([1]))).next).toBeUndefined()
    expect(decodeCursor((await fetchPage({ limit: 2 }, ok([1, 2]))).next!)).toEqual({ page: 2, pageSize: 2 })
  })

  it('stops offering next at the last page a cursor can name', async () => {
    const last = encodeCursor({ page: 10_000, pageSize: 2 })
    expect((await fetchPage({ limit: 2, cursor: last }, ok([1, 2]))).next).toBeUndefined()
    const before = encodeCursor({ page: 9_999, pageSize: 2 })
    expect(decodeCursor((await fetchPage({ limit: 2, cursor: before }, ok([1, 2]))).next!)).toEqual({
      page: 10_000,
      pageSize: 2,
    })
  })
})
