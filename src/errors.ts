/**
 * User-facing errors. Every failure a tool can hit becomes a ToolError with a
 * stable `code` (for programs) and a plain-language `message` (for the
 * operator reading the answer). Tokens and upstream messages never reach the
 * message or the details; of a Steve response body only `errors[].code` and
 * `errors[].message` do (see steveErrorsOf), so the operator can see what
 * Steve objected to.
 */

import { SteveAuthError, SteveError, SteveTransientError, SteveValidationError } from '@vrsttl/steve-api-client'
import { ZodError } from 'zod'

/** Stable error codes a tool call can fail with. */
export type ToolErrorCode =
  | 'invalid_input'
  | 'no_credentials'
  | 'unknown_tool'
  | 'not_found'
  | 'steve_rejected_request'
  | 'result_too_large'
  | 'file_too_large'
  | 'steve_rate_limited'
  | 'internal_error'
  | 'steve_auth_failed'
  | 'steve_outcome_unknown'
  | 'steve_unexpected_response'
  | 'steve_unavailable'
  | 'confirmation_invalid'
  | 'preflight_failed'
  | 'already_exists'
  | 'steve_conflict'
  | 'replace_incomplete'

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

const MAX_STEVE_ERRORS = 5
const MAX_STEVE_TEXT = 200

interface SteveErrorSummary {
  code?: string
  message?: string
}

function shortText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text === '' ? undefined : text.slice(0, MAX_STEVE_TEXT)
}

/**
 * Steve's `errors[].code` and `errors[].message` only. The rest of the body
 * (references, echoed input, trace ids) never leaves this function.
 */
function steveErrorsOf(body: unknown): SteveErrorSummary[] {
  const list = typeof body === 'object' && body !== null ? (body as { errors?: unknown }).errors : undefined
  if (!Array.isArray(list)) return []
  const out: SteveErrorSummary[] = []
  for (const entry of list) {
    if (out.length === MAX_STEVE_ERRORS) break
    const { code, message } = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>
    const summary: SteveErrorSummary = {}
    const codeText = shortText(code)
    const messageText = shortText(message)
    if (codeText !== undefined) summary.code = codeText
    if (messageText !== undefined) summary.message = messageText
    if (codeText !== undefined || messageText !== undefined) out.push(summary)
  }
  return out
}

/** Steve's `errors[].code` values of a rejected request (for the audit log), else none. */
export function steveErrorCodes(err: unknown): string[] {
  if (!(err instanceof SteveValidationError)) return []
  return steveErrorsOf(err.steveResponseBody).flatMap((e) => (e.code === undefined ? [] : [e.code]))
}

function rejected(err: SteveValidationError): ToolError {
  const status = err.httpStatus === undefined ? '' : ` (HTTP ${err.httpStatus})`
  const steveErrors = steveErrorsOf(err.steveResponseBody)
  const details: Record<string, unknown> = {}
  if (err.httpStatus !== undefined) details.httpStatus = err.httpStatus
  if (steveErrors.length > 0) details.steveErrors = steveErrors
  const reason =
    steveErrors.length === 0
      ? '. Check the values you entered.'
      : `: ${steveErrors.map((e) => [e.code, e.message].filter(Boolean).join(': ')).join('; ')}`
  return new ToolError(
    'steve_rejected_request',
    `Steve rejected the request${status}${reason}`,
    Object.keys(details).length === 0 ? {} : { details },
  )
}

function fromValidation(err: SteveValidationError): ToolError {
  switch (err.reason) {
    case 'not_found':
      return new ToolError('not_found', 'Steve has no record matching this request.')
    case 'unexpected_redirect':
      return new ToolError('steve_unexpected_response', UNEXPECTED_RESPONSE)
    case 'invalid_page_size':
      return new ToolError('invalid_input', 'The number of rows requested is not valid. Use a whole number from 1 to 100.')
    default:
      return rejected(err)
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
      'Steve did not accept the API credentials for this environment. Check the client ID and secret you configured for it.',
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
