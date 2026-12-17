import type { SteveEnv } from '@vrsttl/steve-api-client'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll } from 'vitest'

import type { WriteAuditEntry } from '../../src/audit-log.js'
import { createBudgetTracker, type BudgetTracker } from '../../src/budget.js'
import { createConfirmationStore } from '../../src/confirmations.js'
import type { OrderLocks } from '../../src/order-lock.js'
import { createClientFactory } from '../../src/steve-client.js'
import type { Tenant } from '../../src/tenant.js'
import type { AuditSink, ToolDefinition } from '../../src/tools/define.js'
import { TOOLS, runTool, type ToolOutcome } from '../../src/tools/registry.js'
import { sandboxOnlyTenant } from '../fixtures/tenant.fixture.js'

export const BASE: Record<SteveEnv, string> = {
  sandbox: 'https://fulfillment-api.sandbox.steve.niceshops.com/v2',
  prod: 'https://fulfillment-api.steve.niceshops.com/v2',
}
export const TOKEN_URL: Record<SteveEnv, string> = {
  sandbox: 'https://authentication-api.sandbox.steve.niceshops.com/oauth/token',
  prod: 'https://authentication-api.steve.niceshops.com/oauth/token',
}

export const server = setupServer()

export function useMsw(): void {
  beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
  afterEach(() => server.resetHandlers())
  afterAll(() => server.close())
}

export function json(body: unknown, status = 200): Response {
  return HttpResponse.json(body as Record<string, unknown>, { status })
}

/**
 * Mock the token endpoint plus one GET route (MSW path syntax, e.g.
 * `/order/:orderNumber`). Returns the URLs the route received.
 */
export function steveGet(
  path: string,
  respond: (url: URL) => Response | Promise<Response>,
  env: SteveEnv = 'sandbox',
): URL[] {
  const urls: URL[] = []
  server.use(
    http.post(TOKEN_URL[env], () => HttpResponse.json({ access_token: 'tok', token_type: 'Bearer', expires_in: 3600 })),
    http.get(`${BASE[env]}${path}`, ({ request }) => {
      const url = new URL(request.url)
      urls.push(url)
      return respond(url)
    }),
  )
  return urls
}

/** Count token endpoint calls from now on (overrides the token handler of steveGet). */
export function countTokenCalls(env: SteveEnv = 'sandbox'): () => number {
  let calls = 0
  server.use(
    http.post(TOKEN_URL[env], () => {
      calls += 1
      return HttpResponse.json({ access_token: 'tok', token_type: 'Bearer', expires_in: 3600 })
    }),
  )
  return () => calls
}

export interface CallOptions {
  tenant?: Tenant
  budget?: BudgetTracker
  audit?: AuditSink
}

export function call(name: string, input: unknown, opts: CallOptions = {}): Promise<ToolOutcome> {
  return runTool(name, input, {
    tenant: opts.tenant ?? sandboxOnlyTenant,
    createClient: createClientFactory({ maxAttempts: 1 }),
    budget: opts.budget ?? createBudgetTracker(),
    audit: opts.audit,
  })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function resultOf(outcome: ToolOutcome): any {
  if (!outcome.ok) throw new Error(`expected success, got ${JSON.stringify(outcome.error)}`)
  return outcome.result
}

export function errorOf(outcome: ToolOutcome) {
  if (outcome.ok) throw new Error(`expected an error, got ${JSON.stringify(outcome.result)}`)
  return outcome.error
}

/** A collection page `{ pagination, data }`. */
export function collection(rows: unknown[]): Record<string, unknown> {
  return { pagination: { page: 1, pageSize: rows.length }, data: rows }
}

export function query(url: URL): Record<string, string> {
  return Object.fromEntries(url.searchParams.entries())
}

/**
 * The query exactly as it went on the wire: keys decoded, values still
 * percent-encoded, so a test sees "+" as %2B and ":" as %3A.
 */
export function rawQuery(url: URL): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of url.search.slice(1).split('&')) {
    if (part === '') continue
    const eq = part.indexOf('=')
    out[decodeURIComponent(part.slice(0, eq))] = part.slice(eq + 1)
  }
  return out
}

export interface SteveRequest {
  url: URL
  body: unknown
}

/**
 * Mock the token endpoint plus one route of any method (MSW path syntax).
 * Returns the requests the route received, with their JSON bodies.
 */
export function steveRoute(
  method: 'get' | 'post' | 'patch' | 'delete',
  path: string,
  respond: (req: SteveRequest) => Response | Promise<Response>,
  env: SteveEnv = 'sandbox',
): SteveRequest[] {
  const requests: SteveRequest[] = []
  server.use(
    http.post(TOKEN_URL[env], () => HttpResponse.json({ access_token: 'tok', token_type: 'Bearer', expires_in: 3600 })),
    http[method](`${BASE[env]}${path}`, async ({ request }) => {
      const text = await request.text()
      const req = { url: new URL(request.url), body: text === '' ? undefined : JSON.parse(text) }
      requests.push(req)
      return respond(req)
    }),
  )
  return requests
}

export interface WriteHarnessOptions {
  tenant?: Tenant
  now?: () => number
  tools?: readonly ToolDefinition[]
  /** Order locks (default: the in-memory fallback of runTool). */
  locks?: OrderLocks
}

/** Runs tools with one shared confirmation store, budget and an in-memory audit log. */
export function writeHarness(opts: WriteHarnessOptions = {}) {
  const confirmations = createConfirmationStore(opts.now)
  const audit: WriteAuditEntry[] = []
  /** Waits a tool asked for (no real waiting in tests). */
  const sleeps: number[] = []
  const budget = createBudgetTracker()
  const tenant = opts.tenant ?? sandboxOnlyTenant
  const run = (name: string, input: unknown) =>
    runTool(
      name,
      input,
      {
        tenant,
        createClient: createClientFactory({ maxAttempts: 1 }),
        budget,
        confirmations,
        writeAudit: async (entry) => {
          audit.push(entry)
        },
        sleep: async (ms) => {
          sleeps.push(ms)
        },
        locks: opts.locks,
      },
      opts.tools ?? TOOLS,
    )
  /** Preview, expect a confirmation_id, then confirm it with the same env. */
  const previewAndConfirm = async (name: string, input: Record<string, unknown>) => {
    const preview = resultOf(await run(name, input))
    if (typeof preview.confirmation_id !== 'string') throw new Error(`no confirmation_id: ${JSON.stringify(preview)}`)
    return run(name, { env: input.env, confirmation_id: preview.confirmation_id })
  }
  return { confirmations, audit, sleeps, budget, tenantId: tenant.tenantId, run, previewAndConfirm }
}
