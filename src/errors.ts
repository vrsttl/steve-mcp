/**
 * User-facing errors. Every failure a tool can hit becomes a ToolError with a
 * stable `code` (for programs) and a plain-language `message` (for the
 * operator reading the answer). Steve response bodies, upstream messages and
 * tokens never reach the message or the details.
 */

import { SteveAuthError, SteveError, SteveTransientError, SteveValidationError } from '@vrsttl/steve-api-client'
import { ZodError } from 'zod'

/** HTTP status the REST adapter answers with for each code. */
export const TOOL_ERROR_STATUS = {
  invalid_input: 400,
  unauthorized: 401,
  no_credentials: 403,
  unknown_tool: 404,
  not_found: 404,
  method_not_allowed: 405,
  payload_too_large: 413,
  steve_rejected_request: 422,
  result_too_large: 422,
  file_too_large: 422,
  steve_rate_limited: 429,
  internal_error: 500,
  steve_auth_failed: 502,
  steve_outcome_unknown: 502,
  steve_unexpected_response: 502,
  steve_unavailable: 503,
} as const

export type ToolErrorCode = keyof typeof TOOL_ERROR_STATUS

export interface ToolErrorBody {
  code: ToolErrorCode
  message: string
  retryAfterSeconds?: number
  details?: Record<string, unknown>
}

export class ToolError extends Error {
  readonly code: ToolErrorCode
  readonly retryAfterSeconds?: number
  readonly details?: Record<string, unknown>

  constructor(
    code: ToolErrorCode,
    message: string,
    opts: { retryAfterSeconds?: number; details?: Record<string, unknown> } = {},
  ) {
    super(message)
    this.name = 'ToolError'
    this.code = code
    this.retryAfterSeconds = opts.retryAfterSeconds
    this.details = opts.details
  }

  toBody(): ToolErrorBody {
    const body: ToolErrorBody = { code: this.code, message: this.message }
    if (this.retryAfterSeconds !== undefined) body.retryAfterSeconds = this.retryAfterSeconds
    if (this.details !== undefined) body.details = this.details
    return body
  }
}

export function httpStatusFor(code: ToolErrorCode): number {
  return TOOL_ERROR_STATUS[code]
}

const UNEXPECTED_RESPONSE = 'Steve sent an answer we could not use. Try again later; if it keeps happening, contact support.'

function fromTransient(err: SteveTransientError): ToolError {
  if (err.outcomeUnknown) {
    return new ToolError(
      'steve_outcome_unknown',
      'Steve did not confirm the request, so it may or may not have been applied. Check in Steve before trying again.',
    )
  }
  if (err.retryAfterMs !== undefined) {
    const seconds = Math.ceil(err.retryAfterMs / 1000)
    return new ToolError('steve_rate_limited', `Steve is limiting requests right now. Try again in ${seconds} seconds.`, {
      retryAfterSeconds: seconds,
    })
  }
  if (err.httpStatus === 429) {
    return new ToolError('steve_rate_limited', 'Steve is limiting requests right now. Try again in a few minutes.')
  }
  return new ToolError('steve_unavailable', 'Steve is not responding right now. Try again in a few minutes.')
}

function fromValidation(err: SteveValidationError): ToolError {
  switch (err.reason) {
    case 'not_found':
      return new ToolError('not_found', 'Steve has no record matching this request.')
    case 'unexpected_redirect':
      return new ToolError('steve_unexpected_response', UNEXPECTED_RESPONSE)
    case 'invalid_page_size':
      return new ToolError('invalid_input', 'The number of rows requested is not valid. Use a whole number from 1 to 100.')
    default: {
      // Only the status: Steve echoes submitted values (names, streets) in its body.
      const status = err.httpStatus === undefined ? '' : ` (HTTP ${err.httpStatus})`
      return new ToolError(
        'steve_rejected_request',
        `Steve rejected the request${status}. Check the values you entered.`,
        err.httpStatus === undefined ? {} : { details: { httpStatus: err.httpStatus } },
      )
    }
  }
}

function fromZod(err: ZodError): ToolError {
  const issues = err.issues.slice(0, 10).map((issue) => ({
    field: issue.path.length > 0 ? issue.path.map(String).join('.') : '(input)',
    problem: issue.message,
  }))
  const summary = issues.map((i) => `${i.field}: ${i.problem}`).join('; ')
  return new ToolError('invalid_input', `Some inputs are not valid. ${summary}`, { details: { issues } })
}

/** Map anything a tool can throw to a safe ToolError. */
export function toToolError(err: unknown): ToolError {
  if (err instanceof ToolError) return err
  if (err instanceof SteveAuthError) {
    return new ToolError(
      'steve_auth_failed',
      'Steve did not accept the API credentials for this environment. Ask an administrator to check the client id and secret.',
    )
  }
  if (err instanceof SteveTransientError) return fromTransient(err)
  if (err instanceof SteveValidationError) return fromValidation(err)
  if (err instanceof SteveError) {
    return err.steveErrorCode === 'page_cap_reached'
      ? new ToolError('result_too_large', 'The result is too large to return at once. Narrow the filters and try again.')
      : new ToolError('steve_unexpected_response', UNEXPECTED_RESPONSE)
  }
  if (err instanceof ZodError) return fromZod(err)
  return new ToolError('internal_error', 'Something went wrong on our side. Try again; if it keeps failing, contact support.')
}
