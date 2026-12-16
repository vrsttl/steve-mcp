import { SteveAuthError, SteveError, SteveTransientError, SteveValidationError } from '@vrsttl/steve-api-client'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { TOOL_ERROR_STATUS, ToolError, httpStatusFor, toToolError } from '../src/errors.js'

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

  it('maps a rejected request without leaking the Steve response body', () => {
    const err = new SteveValidationError('HTTP 422: {"street":"Secret Street 1"}', {
      reason: 'steve_4xx',
      httpStatus: 422,
      steveResponseBody: { errors: [{ code: 'X', message: 'Secret Street 1' }] },
    })
    const mapped = toToolError(err)
    expect(mapped.code).toBe('steve_rejected_request')
    expect(mapped.details).toEqual({ httpStatus: 422 })
    expect(JSON.stringify(mapped.toBody())).not.toContain('Secret Street')
    expect(mapped.message).toContain('HTTP 422')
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

describe('httpStatusFor', () => {
  it('returns the status for every code', () => {
    for (const [code, status] of Object.entries(TOOL_ERROR_STATUS)) {
      expect(httpStatusFor(code as keyof typeof TOOL_ERROR_STATUS)).toBe(status)
    }
    expect(httpStatusFor('steve_rate_limited')).toBe(429)
    expect(httpStatusFor('unauthorized')).toBe(401)
  })
})
