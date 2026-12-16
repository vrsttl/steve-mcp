import { describe, expect, it } from 'vitest'

import { dataInvalidBody, dateFilterCases } from '../fixtures/date-filters.fixture.js'
import { call, collection, errorOf, json, rawQuery, resultOf, steveGet, useMsw } from '../helpers/steve.js'

useMsw()

/** Steve's accepted shapes: Y-m-d for date filters, Y-m-d\TH:i:sP for date-times. */
const STEVE_DATE = /^\d{4}-\d{2}-\d{2}$/
const STEVE_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/

describe('date filters go out in the exact format Steve accepts', () => {
  it.each(dateFilterCases)('$name', async ({ tool, path, input, sent }) => {
    const urls = steveGet(path, () => json(collection([])))
    resultOf(await call(tool, input))
    expect(urls).toHaveLength(1)
    const raw = rawQuery(urls[0])
    expect(raw).toMatchObject(sent)
    for (const key of Object.keys(sent)) {
      const value = decodeURIComponent(raw[key])
      if (value.includes('T')) expect(value).toMatch(STEVE_DATE_TIME)
      else if (value.includes('-')) expect(value).toMatch(STEVE_DATE)
    }
  })
})

describe('a Steve 400', () => {
  it("surfaces Steve's error codes and messages, and nothing else from the body", async () => {
    steveGet('/order', () => json(dataInvalidBody, 400))
    const error = errorOf(await call('order_list', { orderDateFrom: '2026-12-01', orderDateTo: '2026-12-02' }))
    expect(error.code).toBe('steve_rejected_request')
    expect(error.message).toBe(
      'Steve rejected the request (HTTP 400): DATA_INVALID: The query.filter.orderDateFrom does not match the format Y-m-d\\TH:i:sP.; DATA_INVALID: The query.filter.orderDateTo does not match the format Y-m-d\\TH:i:sP.',
    )
    expect(error.details).toEqual({
      httpStatus: 400,
      steveErrors: [
        { code: 'DATA_INVALID', message: 'The query.filter.orderDateFrom does not match the format Y-m-d\\TH:i:sP.' },
        { code: 'DATA_INVALID', message: 'The query.filter.orderDateTo does not match the format Y-m-d\\TH:i:sP.' },
      ],
    })
    const all = JSON.stringify(error)
    expect(all).not.toContain('Hauptstrasse')
    expect(all).not.toContain('internal-trace-id')
    expect(all).not.toContain('references')
  })
})
