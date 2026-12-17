/**
 * Shared input fields and paging helpers. Every list tool reads ONE Steve page
 * per call (budget) and returns a compact summary with a `next` cursor.
 */

import { SteveValidationError } from '@vrsttl/steve-api-client'
import { z } from 'zod'

import { ToolError } from '../errors.js'

/**
 * Response shapes as the tools read them: every field optional and nullable,
 * nested too (Steve sends null for absent values in several places).
 */
export type Loose<T> = {
  [K in keyof T]?: unknown extends T[K]
    ? unknown
    :
    | (NonNullable<T[K]> extends ReadonlyArray<infer U>
        ? Array<U extends object ? Loose<U> : U>
        : NonNullable<T[K]> extends object
          ? Loose<NonNullable<T[K]>>
          : NonNullable<T[K]>)
    | null
}

export const envField = z
  .enum(['sandbox', 'prod'])
  .optional()
  .describe(
    'Steve environment: "sandbox" (test data) or "prod" (live). Leave empty for the default environment (STEVE_ENV).',
  )

export const limitField = z
  .number()
  .int()
  .min(1)
  .max(100)
  .default(20)
  .describe('Most rows to return, 1 to 100. Default 20.')

export const cursorField = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe('To see more rows, pass the "next" value from the previous answer and keep the same filters.')

const DATE = /^\d{4}-\d{2}-\d{2}$/
const DATE_TIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2}))?$/

/** A YYYY-MM-DD string that names a day that exists (no 2099-02-29, no month 13). */
function isCalendarDate(value: string): boolean {
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

export function dateField(description: string) {
  return z
    .string()
    .regex(DATE, 'Use the format YYYY-MM-DD.')
    .refine(isCalendarDate, 'Use a real calendar date, for example 2026-02-28.')
    .describe(description)
}

export function dateTimeField(description: string) {
  return z
    .string()
    .regex(DATE_TIME, 'Use YYYY-MM-DD, or a full date and time such as 2026-12-01T08:00:00Z.')
    .describe(description)
}

export function idField(description: string) {
  return z.string().trim().min(1).max(100).describe(description)
}

export function codeListField(description: string, max = 100) {
  return z.array(z.string().trim().min(1).max(100)).min(1).max(max).describe(description)
}

const DATE_TIME_PARTS = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/

/**
 * Steve's date-time filters accept exactly Y-m-d\TH:i:sP (PHP): seconds, no
 * fraction, a numeric offset. "Z", a fraction or missing seconds get HTTP 400.
 * A bare date becomes the start (or end) of that day in UTC; a date-time keeps
 * its wall time and offset, with "Z" written as +00:00.
 */
export function toDateTime(value: string | undefined, endOfDay: boolean): string | undefined {
  if (value === undefined) return undefined
  if (value.length === 10) return `${value}T${endOfDay ? '23:59:59' : '00:00:00'}+00:00`
  const parts = DATE_TIME_PARTS.exec(value)
  if (!parts) return value
  const [, date, hoursMinutes, seconds = '00', offset] = parts
  return `${date}T${hoursMinutes}:${seconds}${offset === 'Z' ? '+00:00' : offset}`
}

/** An instant as a Steve date-time filter value, in UTC. */
export function steveTimestamp(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 19)}+00:00`
}

export function joinList(values: readonly string[] | undefined): string | undefined {
  return values?.join(',')
}

/** Drop undefined, null, empty strings, empty arrays and empty objects, to keep answers short. */
export function compact<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value) && value.length === 0) continue
    if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) continue
    out[key] = value
  }
  return out as Partial<T>
}

export function sum(values: ReadonlyArray<number | null | undefined>): number {
  return values.reduce<number>((total, n) => total + (n ?? 0), 0)
}

export function rowsOf<T>(data: { data?: T[] } | undefined): T[] {
  return data?.data ?? []
}

const UNUSABLE = 'Steve sent an empty answer. Try again later; if it keeps happening, contact support.'

/** A 2xx without a body cannot be summarised. */
export function requireData<T>(data: T | undefined): T {
  if (data === undefined) throw new ToolError('steve_unexpected_response', UNUSABLE)
  return data
}

/** Run a Steve call; a "not found" answer becomes undefined. */
export async function notFoundAsUndefined<T>(call: () => Promise<T>): Promise<T | undefined> {
  try {
    return await call()
  } catch (err) {
    if (err instanceof SteveValidationError && err.reason === 'not_found') return undefined
    throw err
  }
}

interface CursorState {
  page: number
  pageSize: number
}

const MAX_PAGE = 10_000

export function encodeCursor(state: CursorState): string {
  return btoa(JSON.stringify({ p: state.page, s: state.pageSize }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function isPositiveInt(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max
}

export function decodeCursor(cursor: string): CursorState {
  let parsed: unknown
  try {
    parsed = JSON.parse(atob(cursor.replace(/-/g, '+').replace(/_/g, '/')))
  } catch {
    parsed = undefined
  }
  const { p, s } = (parsed ?? {}) as { p?: unknown; s?: unknown }
  if (!isPositiveInt(p, MAX_PAGE) || !isPositiveInt(s, 100)) {
    throw new ToolError('invalid_input', 'The "next" value is not valid. Run the request again without it.')
  }
  return { page: p, pageSize: s }
}

export interface PageInput {
  limit: number
  cursor?: string
}

export interface Page<T> {
  rows: T[]
  next?: string
}

/**
 * Read one page. The cursor carries page and page size; a 404 (returned or
 * thrown as not_found) is an empty page.
 */
export async function fetchPage<T>(
  input: PageInput,
  call: (page: number, pageSize: number) => Promise<{ data?: { data?: T[] }; response: Response }>,
): Promise<Page<T>> {
  const { page, pageSize } = input.cursor ? decodeCursor(input.cursor) : { page: 1, pageSize: input.limit }
  const result = await notFoundAsUndefined(() => call(page, pageSize))
  const rows = result === undefined || result.response.status === 404 ? [] : rowsOf(requireData(result.data))
  const out: Page<T> = { rows }
  if (rows.length >= pageSize && page < MAX_PAGE) out.next = encodeCursor({ page: page + 1, pageSize })
  return out
}

/** `{ count, <key>: rows, next? }`. */
export function listAnswer<R>(key: string, rows: R[], next: string | undefined): Record<string, unknown> {
  const answer: Record<string, unknown> = { count: rows.length, [key]: rows }
  if (next !== undefined) answer.next = next
  return answer
}

/** Base64 without Node's Buffer (btoa is a global in Node 16+). */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}
