import { describe, expect, it } from 'vitest'

import { DAY_MS } from '../src/budget.js'
import { countRecentOrders, overrideOnlyCounter } from '../src/order-count.js'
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
