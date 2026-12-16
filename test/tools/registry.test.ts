import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { createBudgetTracker } from '../../src/budget.js'
import { createClientFactory } from '../../src/steve-client.js'
import { defineTool, READ_ONLY } from '../../src/tools/define.js'
import { TOOLS, findTool, runTool } from '../../src/tools/registry.js'
import { testKeyring } from '../helpers/keys.js'
import { MemoryKv } from '../helpers/kv.js'
import { bothEnvTenant, noCredentialTenant, prodOnlyTenant, sandboxOnlyTenant } from '../fixtures/tenant.fixture.js'
import { call, countTokenCalls, errorOf, json, resultOf, steveGet, useMsw } from '../helpers/steve.js'

useMsw()

const EXPECTED_TOOLS = [
  'order_get',
  'order_list',
  'delivery_list',
  'delivery_document',
  'delivery_expense_quote',
  'delivery_service_list',
  'stock_get',
  'product_get',
  'product_list',
  'product_journal',
  'product_draft_list',
  'supplier_list',
  'brand_list',
  'manufacturer_list',
  'product_unit_list',
  'country_list',
  'packaging_list',
  'inbound_delivery_list',
  'inbound_delivery_get',
  'report_inventory_movements',
  'report_clearing_orders',
  'api_budget_status',
]

describe('TOOLS', () => {
  it('declares every read tool once, all read-only, each with an env field', () => {
    expect(TOOLS.map((t) => t.name)).toEqual(EXPECTED_TOOLS)
    for (const tool of TOOLS) {
      expect(tool.annotations.readOnlyHint).toBe(true)
      expect(tool.description.length).toBeGreaterThan(40)
      expect(tool.title.length).toBeGreaterThan(3)
      expect(Object.keys(tool.inputSchema.shape)).toContain('env')
      expect(tool.description).not.toMatch(/\u2014/)
    }
  })

  it('finds a tool by name', () => {
    expect(findTool('stock_get')?.name).toBe('stock_get')
    expect(findTool('nope')).toBeUndefined()
  })
})

describe('runTool', () => {
  it('rejects an unknown tool', async () => {
    const error = errorOf(await call('drop_tables', {}))
    expect(error.code).toBe('unknown_tool')
    expect(error.message).toContain('drop_tables')
  })

  it('reports missing credentials for the requested environment', async () => {
    expect(errorOf(await call('stock_get', { productNumbers: ['x'], env: 'sandbox' }, { tenant: prodOnlyTenant })).code).toBe(
      'no_credentials',
    )
    expect(errorOf(await call('api_budget_status', {}, { tenant: noCredentialTenant })).code).toBe('no_credentials')
  })

  it('accepts a missing input object', async () => {
    expect(resultOf(await call('api_budget_status', undefined)).env).toBe('sandbox')
  })

  it('names the environment that answered', async () => {
    expect(await call('api_budget_status', { env: 'prod' }, { tenant: bothEnvTenant })).toMatchObject({ ok: true, env: 'prod' })
  })

  it('records the Steve requests of a call in the budget, also when it fails', async () => {
    const budget = createBudgetTracker()
    steveGet('/stock', () => json({ data: [] }))
    expect((await call('stock_get', { productNumbers: ['x'] }, { budget })).ok).toBe(true)
    expect((await budget.usage('tenant-sandbox', 'sandbox')).byEndpoint).toEqual({ 'POST token': 1, 'GET /stock': 1 })
    steveGet('/stock', () => json({}, 500))
    expect(errorOf(await call('stock_get', { productNumbers: ['x'] }, { budget })).code).toBe('steve_unavailable')
    expect((await budget.usage('tenant-sandbox', 'sandbox')).byEndpoint['GET /stock']).toBe(2)
  })

  it('audits successes and failures', async () => {
    const audit = vi.fn()
    await call('api_budget_status', {}, { audit, tenant: bothEnvTenant })
    await call('order_get', {}, { audit, tenant: bothEnvTenant })
    await call('nope', {}, { audit })
    expect(audit.mock.calls).toEqual([
      [{ tool: 'api_budget_status', tenantId: 'tenant-both', env: 'sandbox', ok: true }],
      [{ tool: 'order_get', tenantId: 'tenant-both', env: undefined, ok: false, code: 'invalid_input' }],
    ])
  })

  it('keeps the outcome when the audit sink fails', async () => {
    const audit = vi.fn(async () => {
      throw new Error('audit down')
    })
    expect((await call('api_budget_status', {}, { audit })).ok).toBe(true)
    expect(errorOf(await call('order_get', {}, { audit })).code).toBe('invalid_input')
    expect(audit).toHaveBeenCalledTimes(2)
  })

  it('hides an unexpected handler error', async () => {
    const boom = defineTool({
      name: 'boom',
      title: 'Boom',
      description: 'Always fails.',
      inputSchema: z.object({ env: z.enum(['sandbox', 'prod']).optional() }),
      annotations: READ_ONLY,
      async handler() {
        throw new Error('secret detail')
      },
    })
    const outcome = await runTool(
      'boom',
      {},
      { tenant: sandboxOnlyTenant, createClient: createClientFactory() },
      [boom],
    )
    expect(errorOf(outcome)).toEqual({ code: 'internal_error', message: expect.not.stringContaining('secret') })
  })
})

describe('createClientFactory', () => {
  it('refuses an environment the tenant has no credentials for', () => {
    const factory = createClientFactory()
    expect(() => factory(prodOnlyTenant, 'sandbox')).toThrow(expect.objectContaining({ code: 'no_credentials' }))
    expect(factory(bothEnvTenant, 'prod').shopCode).toBe('PRODSHOP')
  })

  it('shares tokens through the KV cache when one is given', async () => {
    const kv = new MemoryKv()
    const keyring = await testKeyring()
    const factory = createClientFactory({ tokenCache: { kv, keyring }, maxAttempts: 1 })
    steveGet('/stock', () => json({ data: [] }))
    const outcome = await runTool('stock_get', { productNumbers: ['x'] }, { tenant: sandboxOnlyTenant, createClient: factory })
    expect(outcome.ok).toBe(true)
    expect([...kv.data.keys()][0]).toMatch(/^steve-token:tenant-sandbox:sandbox:/)
    const tokenCalls = countTokenCalls()
    const again = createClientFactory({ tokenCache: { kv, keyring }, maxAttempts: 1 })
    expect((await runTool('stock_get', { productNumbers: ['x'] }, { tenant: sandboxOnlyTenant, createClient: again })).ok).toBe(true)
    expect(tokenCalls()).toBe(0)
  })

  it('reuses a token across calls in one isolate when there is no KV', async () => {
    steveGet('/stock', () => json({ data: [] }))
    const tokenCalls = countTokenCalls()
    const tenant = { ...sandboxOnlyTenant, credentials: { sandbox: { clientId: 'iso', clientSecret: 's', shopCode: 'S' } } }
    for (let i = 0; i < 2; i++) {
      const factory = createClientFactory({ maxAttempts: 1 })
      expect((await runTool('stock_get', { productNumbers: ['x'] }, { tenant, createClient: factory })).ok).toBe(true)
    }
    expect(tokenCalls()).toBe(1)
  })
})

describe('api_budget_status', () => {
  it('compares this instance usage with the cap from the order setting', async () => {
    const budget = createBudgetTracker()
    await budget.record('tenant-both', 'prod', { 'GET /order': 1_250 })
    const result = resultOf(await call('api_budget_status', { env: 'prod' }, { tenant: bothEnvTenant, budget }))
    expect(result).toMatchObject({
      env: 'prod',
      windowDays: 14,
      ordersPer14Days: 50,
      ordersSource: 'override',
      cap: 15_000,
      used: 1_250,
      remaining: 13_750,
      percentUsed: 8.3,
      byEndpoint: { 'GET /order': 1_250 },
      note: expect.stringContaining('set by hand'),
      countedSince: expect.any(String),
    })
  })

  it('starts at zero without a countedSince', async () => {
    const result = resultOf(await call('api_budget_status', {}))
    expect(result).toMatchObject({ used: 0, remaining: 10_000, percentUsed: 0 })
    expect(result.countedSince).toBeUndefined()
  })

  it('never reports a negative remainder', async () => {
    const budget = createBudgetTracker()
    await budget.record('tenant-sandbox', 'sandbox', { 'GET /order': 12_000 })
    expect(resultOf(await call('api_budget_status', {}, { budget })).remaining).toBe(0)
  })

  it('takes the order count from the counter and says when Steve counted it', async () => {
    const outcome = await runTool(
      'api_budget_status',
      {},
      {
        tenant: sandboxOnlyTenant,
        createClient: createClientFactory({ maxAttempts: 1 }),
        budget: createBudgetTracker(),
        orderCount: async () => ({ count: 20, source: 'steve', countedAt: '2026-12-15T09:00:00.000Z', stale: true }),
      },
    )
    expect(resultOf(outcome)).toMatchObject({
      ordersPer14Days: 20,
      ordersSource: 'steve',
      cap: 12_000,
      ordersCountedAt: '2026-12-15T09:00:00.000Z',
      ordersStale: true,
      note: expect.stringContaining('once a day'),
    })
  })

  it('assumes no orders while the count is unknown', async () => {
    const result = resultOf(await call('api_budget_status', {}))
    expect(result).toMatchObject({ ordersPer14Days: 0, ordersSource: 'none', note: expect.stringContaining('not known yet') })
    expect(result.ordersCountedAt).toBeUndefined()
    expect(result.ordersStale).toBeUndefined()
  })

  it('still answers when recording the request count fails', async () => {
    const budget = {
      record: vi.fn(async () => {
        throw new Error('D1 down')
      }),
      usage: async () => ({ total: 0, byEndpoint: {} }),
    }
    expect((await call('api_budget_status', {}, { budget })).ok).toBe(true)
    expect(budget.record).toHaveBeenCalledOnce()
  })

  it('logs a lost budget record with the error kind only', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const budget = {
      record: vi.fn(async () => {
        throw new TypeError('D1 down for tenant-sandbox secret-detail')
      }),
      usage: async () => ({ total: 0, byEndpoint: {} }),
    }
    try {
      expect((await call('api_budget_status', {}, { budget })).ok).toBe(true)
      expect(warn).toHaveBeenCalledOnce()
      const line = String(warn.mock.calls[0][0])
      expect(JSON.parse(line)).toEqual({ level: 'warn', event: 'budget.record_failed', errorKind: 'TypeError' })
      expect(line).not.toContain('secret-detail')
    } finally {
      warn.mockRestore()
    }
  })
})
