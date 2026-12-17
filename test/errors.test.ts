import { SteveAuthError, SteveError, SteveTransientError, SteveValidationError } from '@vrsttl/steve-api-client'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { ToolError, steveErrorCodes, toToolError } from '../src/errors.js'

describe('toToolError', () => {
  it('passes a ToolError through unchanged', () => {
    const err = new ToolError('not_found', 'gone')
    expect(toToolError(err)).toBe(err)
  })

  it('maps an auth error without echoing its message', () => {
    const mapped = toToolError(new SteveAuthError('token body secret-xyz', { httpStatus: 401, attemptedRefresh: true }))
    expect(mapped.code).toBe('steve_auth_failed')
    expect(mapped.message).not.toContain('secret-xyz')
  })

  it('maps a write whose outcome is unknown', () => {
    const err = new SteveTransientError('timeout', { attempts: 1, outcomeUnknown: true })
    expect(toToolError(err).code).toBe('steve_outcome_unknown')
  })

  it('maps a long Retry-After to rate limited with whole seconds', () => {
    const mapped = toToolError(new SteveTransientError('slow down', { attempts: 1, httpStatus: 429, retryAfterMs: 2500 }))
    expect(mapped.code).toBe('steve_rate_limited')
    expect(mapped.retryAfterSeconds).toBe(3)
    expect(mapped.toBody()).toEqual({ code: 'steve_rate_limited', message: mapped.message, retryAfterSeconds: 3 })
  })

  it('maps a 429 without Retry-After to rate limited without a wait', () => {
    const mapped = toToolError(new SteveTransientError('slow down', { attempts: 3, httpStatus: 429 }))
    expect(mapped.code).toBe('steve_rate_limited')
    expect(mapped.retryAfterSeconds).toBeUndefined()
  })

  it('maps other transient failures to unavailable', () => {
    expect(toToolError(new SteveTransientError('503', { attempts: 3, httpStatus: 503 })).code).toBe('steve_unavailable')
  })

  it('maps not_found, redirect and page size reasons', () => {
    expect(toToolError(new SteveValidationError('x', { reason: 'not_found', httpStatus: 404 })).code).toBe('not_found')
    expect(toToolError(new SteveValidationError('x', { reason: 'unexpected_redirect', httpStatus: 302 })).code).toBe(
      'steve_unexpected_response',
    )
    expect(toToolError(new SteveValidationError('x', { reason: 'invalid_page_size' })).code).toBe('invalid_input')
  })

  it("maps a rejected request to Steve's error codes and messages, without the rest of the body", () => {
    const err = new SteveValidationError('HTTP 422: {"street":"Secret Street 1"}', {
      reason: 'steve_4xx',
      httpStatus: 422,
      steveResponseBody: {
        errors: [{ code: 'DATA_INVALID', message: 'The zip code is not valid.', references: { street: 'Secret Street 1' } }],
        street: 'Secret Street 1',
      },
    })
    const mapped = toToolError(err)
    expect(mapped.code).toBe('steve_rejected_request')
    expect(mapped.message).toBe('Steve rejected the request (HTTP 422): DATA_INVALID: The zip code is not valid.')
    expect(mapped.details).toEqual({
      httpStatus: 422,
      steveErrors: [{ code: 'DATA_INVALID', message: 'The zip code is not valid.' }],
    })
    expect(JSON.stringify(mapped.toBody())).not.toContain('Secret Street')
  })

  it('keeps the generic hint when the body has no usable errors list', () => {
    for (const body of [undefined, null, 'oops', { errors: 'nope' }, { errors: [null, 5, {}, { code: '  ', message: 7 }] }]) {
      const mapped = toToolError(new SteveValidationError('x', { reason: 'steve_4xx', httpStatus: 400, steveResponseBody: body }))
      expect(mapped.message).toBe('Steve rejected the request (HTTP 400). Check the values you entered.')
      expect(mapped.details).toEqual({ httpStatus: 400 })
    }
  })

  it('shows an error with only a code or only a message, at most five, each cut to 200 characters', () => {
    const long = 'm'.repeat(250)
    const errors = [{ code: 'ONLY_CODE' }, { message: 'Only a message.' }, { code: 'C3', message: long }, { code: 'C4' }, { code: 'C5' }, { code: 'C6' }]
    const mapped = toToolError(
      new SteveValidationError('x', { reason: 'steve_4xx', httpStatus: 400, steveResponseBody: { errors } }),
    )
    expect(mapped.details).toEqual({
      httpStatus: 400,
      steveErrors: [
        { code: 'ONLY_CODE' },
        { message: 'Only a message.' },
        { code: 'C3', message: 'm'.repeat(200) },
        { code: 'C4' },
        { code: 'C5' },
      ],
    })
    expect(mapped.message).toBe(
      `Steve rejected the request (HTTP 400): ONLY_CODE; Only a message.; C3: ${'m'.repeat(200)}; C4; C5`,
    )
  })

  it("shows Steve's errors when the status is unknown", () => {
    const mapped = toToolError(
      new SteveValidationError('x', { reason: 'steve_4xx', steveResponseBody: { errors: [{ code: 'DATA_INVALID' }] } }),
    )
    expect(mapped.message).toBe('Steve rejected the request: DATA_INVALID')
    expect(mapped.details).toEqual({ steveErrors: [{ code: 'DATA_INVALID' }] })
  })

  it('maps a rejected request without a status', () => {
    const mapped = toToolError(new SteveValidationError('x', { reason: 'steve_4xx' }))
    expect(mapped.code).toBe('steve_rejected_request')
    expect(mapped.details).toBeUndefined()
    expect(mapped.message).not.toContain('HTTP')
  })

  it('maps a page cap to result_too_large and other Steve errors to unexpected response', () => {
    expect(toToolError(new SteveError('cap', 'page_cap_reached')).code).toBe('result_too_large')
    expect(toToolError(new SteveError('weird', 'page_failed')).code).toBe('steve_unexpected_response')
  })

  it('maps a zod error to invalid_input with field names', () => {
    const parsed = z.object({ orderNumber: z.string() }).safeParse({ orderNumber: 5 })
    if (parsed.success) throw new Error('expected a parse failure')
    const mapped = toToolError(parsed.error)
    expect(mapped.code).toBe('invalid_input')
    expect(mapped.message).toContain('orderNumber')
    expect(mapped.details).toEqual({ issues: [{ field: 'orderNumber', problem: expect.any(String) }] })
  })

  it('names the whole input when a zod issue has no path', () => {
    const parsed = z.string().safeParse(1)
    if (parsed.success) throw new Error('expected a parse failure')
    expect(toToolError(parsed.error).details).toEqual({ issues: [{ field: '(input)', problem: expect.any(String) }] })
  })

  it('hides the message of an unknown error', () => {
    const mapped = toToolError(new Error('bearer abc.def.ghi'))
    expect(mapped.code).toBe('internal_error')
    expect(mapped.message).not.toContain('abc.def')
    expect(toToolError('plain string').code).toBe('internal_error')
  })
})

describe('ToolError', () => {
  it('omits empty optional fields from the body', () => {
    expect(new ToolError('not_found', 'gone').toBody()).toEqual({ code: 'not_found', message: 'gone' })
    expect(new ToolError('invalid_input', 'bad', { details: { a: 1 } }).toBody()).toEqual({
      code: 'invalid_input',
      message: 'bad',
      details: { a: 1 },
    })
  })
})

describe('steveErrorCodes', () => {
  it('lists the codes of a rejected request and nothing else', () => {
    const err = new SteveValidationError('conflict', {
      reason: 'steve_4xx',
      httpStatus: 409,
      steveResponseBody: { errors: [{ code: 'A', message: 'secret street' }, { message: 'no code' }, { code: 'B' }] },
    })
    expect(steveErrorCodes(err)).toEqual(['A', 'B'])
    expect(steveErrorCodes(new SteveTransientError('x', { attempts: 1 }))).toEqual([])
    expect(steveErrorCodes(undefined)).toEqual([])
  })
})
