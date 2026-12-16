/**
 * REST adapter: `POST /api/tools/{name}` runs a registry tool with the JSON
 * body as input; `GET /api/openapi.json` describes them. Thin: tenant
 * resolution, body parsing and status mapping only.
 */

import type { BudgetTracker } from '../budget.js'
import type { OrderCounter } from '../order-count.js'
import { ToolError, httpStatusFor, toToolError, type ToolErrorBody } from '../errors.js'
import type { TenantResolver } from '../tenant.js'
import type { AuditSink, ToolDefinition } from '../tools/define.js'
import { TOOLS, runTool, type ClientFactory } from '../tools/registry.js'
import { buildOpenApi } from './openapi.js'

export interface RestDeps {
  resolveTenant: TenantResolver
  createClient: ClientFactory
  audit?: AuditSink
  budget?: BudgetTracker
  orderCount?: OrderCounter
  tools?: readonly ToolDefinition[]
}

/** Tool inputs are small; anything larger is a mistake or abuse. */
export const MAX_BODY_BYTES = 64 * 1024

const TOOL_PATH = /^\/api\/tools\/([a-z][a-z0-9_]{0,63})$/

function errorResponse(error: ToolErrorBody, headers: Record<string, string> = {}): Response {
  const responseHeaders = new Headers(headers)
  if (error.retryAfterSeconds !== undefined) responseHeaders.set('Retry-After', String(error.retryAfterSeconds))
  return Response.json({ error }, { status: httpStatusFor(error.code), headers: responseHeaders })
}

function methodNotAllowed(allow: string): Response {
  const error = new ToolError('method_not_allowed', `Use ${allow} for this address.`)
  return errorResponse(error.toBody(), { Allow: allow })
}

const TOO_LARGE = 'The request is too large. Tool inputs must stay under 64 KB.'

/** Read the body, counting bytes as they arrive; stop and cancel past the limit. */
async function readBody(request: Request): Promise<string> {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY_BYTES) {
      await reader.cancel()
      throw new ToolError('payload_too_large', TOO_LARGE)
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

async function readInput(request: Request): Promise<unknown> {
  const text = await readBody(request)
  if (text.trim().length === 0) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new ToolError('invalid_input', 'The request body is not valid JSON.')
  }
}

/** Handle `/api/...` requests; returns undefined for paths this adapter does not own. */
export async function handleRest(request: Request, deps: RestDeps): Promise<Response | undefined> {
  const tools = deps.tools ?? TOOLS
  const url = new URL(request.url)
  if (url.pathname === '/api/openapi.json') {
    if (request.method !== 'GET') return methodNotAllowed('GET')
    return Response.json(buildOpenApi(tools, url.origin))
  }
  const match = TOOL_PATH.exec(url.pathname)
  if (!match) return undefined
  if (request.method !== 'POST') return methodNotAllowed('POST')

  const tenant = await deps.resolveTenant(request)
  if (!tenant) {
    const error = new ToolError('unauthorized', 'Send an API key from the settings page as "Authorization: Bearer <key>".')
    return errorResponse(error.toBody(), { 'WWW-Authenticate': 'Bearer' })
  }
  let input: unknown
  try {
    input = await readInput(request)
  } catch (err) {
    return errorResponse(toToolError(err).toBody())
  }
  const outcome = await runTool(
    match[1],
    input,
    { tenant, createClient: deps.createClient, audit: deps.audit, budget: deps.budget, orderCount: deps.orderCount },
    tools,
  )
  return outcome.ok ? Response.json({ env: outcome.env, result: outcome.result }) : errorResponse(outcome.error)
}
