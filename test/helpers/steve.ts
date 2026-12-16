import type { SteveEnv } from '@vrsttl/steve-api-client'
import { http, HttpResponse } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll } from 'vitest'

import { createBudgetTracker, type BudgetTracker } from '../../src/budget.js'
import { createClientFactory } from '../../src/steve-client.js'
import type { Tenant } from '../../src/tenant.js'
import type { AuditSink } from '../../src/tools/define.js'
import { runTool, type ToolOutcome } from '../../src/tools/registry.js'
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
