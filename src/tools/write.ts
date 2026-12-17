/**
 * Write tools: preview, then confirm. One MCP tool per write, so each keeps
 * its own annotations (and the operator's per-tool approval in the app).
 *
 *  - Preview (no confirmation_id): checks the input, runs read-only
 *    pre-flights against Steve and answers with a plain-language summary and a
 *    confirmation_id. Nothing changes in Steve.
 *  - Confirm (env + confirmation_id only): sends exactly the payload the
 *    preview checked, once, and logs the attempt to the local audit log.
 *
 * The environment is required on every call, with no default.
 */

import { SteveTransientError, SteveValidationError } from '@vrsttl/steve-api-client'
import { z } from 'zod'

import type { WriteAuditEntry, WriteOutcome } from '../audit-log.js'
import { CONFIRMATION_TTL_MS } from '../confirmations.js'
import { ToolError, steveErrorCodes, toToolError, type ToolErrorCode } from '../errors.js'
import type { ToolAnnotations, ToolContext, ToolDefinition } from './define.js'

export const writeEnvField = z
  .enum(['sandbox', 'prod'])
  .describe('Steve environment to change: "sandbox" (test data) or "prod" (live). Required: changes have no default environment.')

export const confirmationIdField = z
  .string()
  .regex(/^[0-9a-f]{64}$/, 'Use the confirmation_id from the preview answer.')
  .optional()
  .describe(
    'Leave empty to preview. To apply a previewed change, send only env and the confirmation_id from the preview (valid 10 minutes, once).',
  )

export const PROD_WARNING =
  'WARNING: this is PRODUCTION. Confirming changes your live warehouse data at niceshops.'

export interface WritePlan<P> {
  /** The record the write changes, as shown to the operator and logged. */
  target: string
  /** Exactly what the confirm sends; it decides the confirmation_id. */
  payload: P
  /** Plain-language lines: what will change. */
  summary: string[]
  warnings?: string[]
  details?: Record<string, unknown>
  /** What the preview saw, for the confirm answer (not part of the id). */
  context?: Record<string, unknown>
}

/** The preview found nothing to change: no confirmation_id is handed out. */
export interface NoChange {
  noChange: true
  target: string
  summary: string[]
  details?: Record<string, unknown>
}

/** Build a NoChange answer (a helper keeps the payload type of the plan clean). */
export function noChange(target: string, summary: string[], details?: Record<string, unknown>): NoChange {
  return details === undefined ? { noChange: true, target, summary } : { noChange: true, target, summary, details }
}

export interface ConflictAnswer {
  code: ToolErrorCode
  message: string
}

export interface WriteToolSpec<F extends z.ZodRawShape, P> {
  name: string
  title: string
  description: string
  /** True when the change removes or cancels something. */
  destructive: boolean
  /** Input fields of a preview (env and confirmation_id are added). */
  fields: F
  /** Read tool the operator should use when the outcome is unknown. */
  checkWith: string
  /** Steve 409 `errors[].code` values and how to answer them. */
  conflicts?: Record<string, ConflictAnswer>
  plan(ctx: ToolContext, input: z.output<z.ZodObject<F>>): Promise<WritePlan<P> | NoChange>
  execute(ctx: ToolContext, write: ConfirmedWrite<P>): Promise<Record<string, unknown>>
}

/** What a confirm hands to execute: the previewed write and the id it was confirmed with. */
export interface ConfirmedWrite<P> {
  target: string
  payload: P
  context: Record<string, unknown>
  confirmationId: string
}

export function writeAnnotations(destructive: boolean): ToolAnnotations {
  return { readOnlyHint: false, destructiveHint: destructive, idempotentHint: false, openWorldHint: true }
}

/** A 429, or a 503 with Retry-After: Steve did not process the request. */
function notProcessed(err: SteveTransientError): boolean {
  return err.httpStatus === 429 || (err.httpStatus === 503 && err.retryAfterMs !== undefined)
}

/** The answer a write gives for a failure of its Steve call (conflicts mapped, unconfirmed writes flagged). */
export function confirmError(err: unknown, spec: { checkWith: string; conflicts?: Record<string, ConflictAnswer> }): ToolError {
  if (err instanceof SteveValidationError && err.httpStatus === 409) {
    const codes = steveErrorCodes(err)
    const known = codes.find((code) => spec.conflicts?.[code] !== undefined)
    if (known !== undefined) {
      const answer = spec.conflicts![known]
      return new ToolError(answer.code, answer.message, { details: { httpStatus: 409, steveErrorCodes: codes } })
    }
  }
  const accepted = err instanceof ToolError && err.code === 'steve_unexpected_response'
  if (accepted || (err instanceof SteveTransientError && !notProcessed(err))) {
    return new ToolError(
      'steve_outcome_unknown',
      `Outcome unknown: Steve did not confirm the change, so it may or may not have been applied. Check with ${spec.checkWith} before doing anything else, and do not repeat the change until you know.`,
      { details: { checkWith: spec.checkWith } },
    )
  }
  return toToolError(err)
}

const REJECTED_CODES = new Set<string>(['steve_rejected_request', 'already_exists', 'steve_conflict', 'not_found'])

/** The audit outcome for a tool error code. */
export function outcomeOf(code: string): WriteOutcome {
  if (code === 'steve_outcome_unknown') return 'outcome_unknown'
  if (code === 'replace_incomplete') return 'partial'
  return REJECTED_CODES.has(code) ? 'rejected' : 'failed'
}

function httpStatusOf(err: unknown): number | undefined {
  return err instanceof SteveValidationError || err instanceof SteveTransientError ? err.httpStatus : undefined
}

/** One audit line: references, the outcome and, for a failed Steve call, its status and error codes. */
export function auditEntry(
  ctx: ToolContext,
  tool: string,
  confirmationId: string,
  entry: { target: string; outcome: WriteOutcome; err?: unknown; code?: string; step?: string },
): WriteAuditEntry {
  const record: WriteAuditEntry = {
    ts: new Date().toISOString(),
    env: ctx.env,
    tool,
    target: entry.target,
    confirmationId,
    outcome: entry.outcome,
  }
  if (entry.step !== undefined) record.step = entry.step
  if (entry.code !== undefined) record.errorCode = entry.code
  const status = httpStatusOf(entry.err)
  if (status !== undefined) record.httpStatus = status
  const codes = steveErrorCodes(entry.err)
  if (codes.length > 0) record.steveErrorCodes = codes
  return record
}

export function defineWriteTool<F extends z.ZodRawShape, P>(spec: WriteToolSpec<F, P>): ToolDefinition {
  const previewSchema = z.object(spec.fields)
  const optionalFields = Object.fromEntries(
    Object.entries(spec.fields).map(([key, schema]) => [key, (schema as z.ZodType).optional()]),
  )
  const inputSchema = z.object({ env: writeEnvField, confirmation_id: confirmationIdField, ...optionalFields })
  const fieldNames = Object.keys(spec.fields)

  async function preview(ctx: ToolContext, input: Record<string, unknown>) {
    const fields = previewSchema.parse(Object.fromEntries(fieldNames.map((key) => [key, input[key]])))
    const plan = await spec.plan(ctx, fields)
    const prodLine = ctx.env === 'prod' ? [PROD_WARNING] : []
    if ('noChange' in plan) {
      const answer: Record<string, unknown> = {
        mode: 'preview',
        changes: false,
        target: plan.target,
        summary: [...prodLine, ...plan.summary],
      }
      if (plan.details !== undefined) answer.details = plan.details
      return answer
    }
    const pending = ctx.confirmations.save({
      tool: spec.name,
      env: ctx.env,
      target: plan.target,
      payload: plan.payload,
      context: plan.context ?? {},
    })
    const answer: Record<string, unknown> = {
      mode: 'preview',
      changes: true,
      target: plan.target,
      summary: [...prodLine, ...plan.summary],
    }
    if (plan.warnings !== undefined && plan.warnings.length > 0) answer.warnings = plan.warnings
    if (plan.details !== undefined) answer.details = plan.details
    answer.confirmation_id = pending.id
    answer.expiresAt = new Date(pending.expiresAt).toISOString()
    answer.next = `Nothing has changed yet. To apply this, call ${spec.name} again with env "${ctx.env}" and this confirmation_id (and nothing else) within ${CONFIRMATION_TTL_MS / 60_000} minutes.`
    return answer
  }

  async function confirm(ctx: ToolContext, id: string, input: Record<string, unknown>) {
    const audit = (entry: { target: string; outcome: WriteOutcome; err?: unknown; code?: string }) =>
      ctx.writeAudit(auditEntry(ctx, spec.name, id, entry))
    const extra = fieldNames.filter((key) => input[key] !== undefined)
    if (extra.length > 0) {
      // Refused before the id is taken, so the corrected id-only call still works.
      await audit({ target: '(unknown)', outcome: 'confirmation_invalid', code: 'invalid_input' })
      throw new ToolError(
        'invalid_input',
        `To confirm, send only env and confirmation_id; the change is the one from the preview. Remove: ${extra.join(', ')}.`,
      )
    }
    let write
    try {
      write = ctx.confirmations.take(id, spec.name, ctx.env)
    } catch (err) {
      await audit({ target: '(unknown)', outcome: 'confirmation_invalid', code: 'confirmation_invalid' })
      throw err
    }
    let result: Record<string, unknown>
    try {
      result = await spec.execute(ctx, {
        target: write.target,
        payload: write.payload as P,
        context: write.context,
        confirmationId: id,
      })
    } catch (err) {
      const error = confirmError(err, spec)
      await audit({ target: write.target, outcome: outcomeOf(error.code), err, code: error.code })
      throw error
    }
    await audit({ target: write.target, outcome: 'ok' })
    return { mode: 'confirm', done: true, target: write.target, ...result }
  }

  return {
    name: spec.name,
    title: spec.title,
    description: `${spec.description} Two steps: call it first without confirmation_id for a preview (nothing changes), then again with env and the confirmation_id to apply it.`,
    inputSchema,
    annotations: writeAnnotations(spec.destructive),
    async handler(ctx, input) {
      const values = input as Record<string, unknown>
      const id = values.confirmation_id as string | undefined
      return id === undefined ? preview(ctx, values) : confirm(ctx, id, values)
    },
  }
}
