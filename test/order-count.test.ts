import { describe, expect, it } from 'vitest'

import { DAY_MS } from '../src/budget.js'
import { countRecentOrders, createSessionOrderCounter, overrideOnlyCounter } from '../src/order-count.js'
import { createClientFactory } from '../src/steve-client.js'
import type { Tenant } from '../src/tenant.js'
import { sandboxOnlyTenant } from './fixtures/tenant.fixture.js'
import { json, query, rawQuery, steveGet, useMsw } from './helpers/steve.js'

useMsw()

const T0 = Date.UTC(2026, 11, 16, 9)
const tenant: Tenant = sandboxOnlyTenant
const steve = () => createClientFactory({ maxAttempts: 1 })(tenant, 'sandbox')

const total = (n: unknown) => json({ pagination: { page: 1, pageSize: 1, totalCount: n }, data: [] })

describe('countRecentOrders', () => {
  it('asks for one date-filtered page with the total count', async () => {
    const urls = steveGet('/order', () => total(42))
    expect(await countRecentOrders(steve(), T0)).toBe(42)
    expect(query(urls[0])).toEqual({
      'filter[shopCode]': 'SBSHOP',
      'filter[orderDateFrom]': '2026-12-02T09:00:00+00:00',
      paginationMode: 'totalCount',
      pageSize: '1',
    })
    expect(rawQuery(urls[0])['filter[orderDateFrom]']).toBe('2026-12-02T09%3A00%3A00%2B00%3A00')
  })

  it('reads a 404 as no orders', async () => {
    steveGet('/order', () => json({}, 404))
    expect(await countRecentOrders(steve(), T0)).toBe(0)
  })

  it('rejects an answer without a usable total', async () => {
    for (const bad of [null, -1, 1.5, 'x']) {
      steveGet('/order', () => total(bad))
      await expect(countRecentOrders(steve(), T0)).rejects.toThrow('Steve did not return an order total')
    }
  })
})

describe('overrideOnlyCounter', () => {
  it('returns the override or an unknown count', async () => {
    expect(await overrideOnlyCounter({ ...tenant, settings: { ordersOverride: 12 } }, 'sandbox', steve())).toEqual({
      count: 12,
      source: 'override',
    })
    expect(await overrideOnlyCounter(tenant, 'sandbox', steve())).toEqual({ count: 0, source: 'none' })
  })
})

describe('createSessionOrderCounter', () => {
  it('uses the override without asking Steve', async () => {
    const counter = createSessionOrderCounter(() => T0)
    const urls = steveGet('/order', () => total(9))
    expect(await counter({ ...tenant, settings: { ordersOverride: 4 } }, 'sandbox', steve())).toEqual({ count: 4, source: 'override' })
    expect(urls).toHaveLength(0)
  })

  it('asks Steve once per process and environment, then answers from memory', async () => {
    const counter = createSessionOrderCounter(() => T0)
    const urls = steveGet('/order', () => total(25))
    const expected = { count: 25, source: 'steve', countedAt: '2026-12-16T09:00:00.000Z' }
    const [a, b] = await Promise.all([counter(tenant, 'sandbox', steve()), counter(tenant, 'sandbox', steve())])
    expect(a).toEqual(expected)
    expect(b).toEqual(expected)
    expect(await counter(tenant, 'sandbox', steve())).toEqual(expected)
    expect(urls).toHaveLength(1)
    expect(query(urls[0])['filter[orderDateFrom]']).toBe('2026-12-02T09:00:00+00:00')
  })

  it('keeps environments apart', async () => {
    const counter = createSessionOrderCounter(() => T0)
    steveGet('/order', () => total(1))
    expect((await counter(tenant, 'sandbox', steve())).count).toBe(1)
    const both = { ...tenant, credentials: { ...tenant.credentials, prod: { clientId: 'p', clientSecret: 's', shopCode: 'P' } } }
    const prodUrls = steveGet('/order', () => total(2), 'prod')
    expect((await counter(both, 'prod', createClientFactory({ maxAttempts: 1 })(both, 'prod'))).count).toBe(2)
    expect(prodUrls).toHaveLength(1)
  })

  it('reports an unknown count after a failure and asks again on the next call', async () => {
    const counter = createSessionOrderCounter()
    steveGet('/order', () => json({ pagination: {} }))
    const failed = await Promise.all([counter(tenant, 'sandbox', steve()), counter(tenant, 'sandbox', steve())])
    expect(failed).toEqual([{ count: 0, source: 'none' }, { count: 0, source: 'none' }])
    const urls = steveGet('/order', () => total(6))
    expect((await counter(tenant, 'sandbox', steve())).count).toBe(6)
    expect(urls).toHaveLength(1)
  })
})
