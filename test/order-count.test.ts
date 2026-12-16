import { describe, expect, it } from 'vitest'

import { DAY_MS } from '../src/budget.js'
import { countRecentOrders, createD1OrderCounter, overrideOnlyCounter, peekOrderCount } from '../src/order-count.js'
import { createClientFactory } from '../src/steve-client.js'
import type { Tenant } from '../src/tenant.js'
import { sandboxOnlyTenant } from './fixtures/tenant.fixture.js'
import { SqliteD1 } from './helpers/d1.js'
import { json, query, rawQuery, steveGet, useMsw } from './helpers/steve.js'

useMsw()

const T0 = Date.UTC(2026, 11, 16, 9)
const tenant: Tenant = sandboxOnlyTenant
const steve = () => createClientFactory({ maxAttempts: 1 })(tenant, 'sandbox')

function setup(now: { at: number } = { at: T0 }) {
  const d1 = new SqliteD1()
  d1.db.prepare('INSERT INTO tenants (id, created_at) VALUES (?, 0)').run(tenant.tenantId)
  return { d1, counter: createD1OrderCounter(d1.asD1(), () => now.at), now }
}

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

describe('createD1OrderCounter', () => {
  it('asks Steve once per day, caches the count and serves it the rest of the day', async () => {
    const { d1, counter, now } = setup()
    const urls = steveGet('/order', () => total(30))
    expect(await counter(tenant, 'sandbox', steve())).toEqual({
      count: 30,
      source: 'steve',
      countedAt: new Date(T0).toISOString(),
    })
    now.at = T0 + 3 * 60 * 60 * 1000
    expect(await counter(tenant, 'sandbox', steve())).toEqual({ count: 30, source: 'steve', countedAt: new Date(T0).toISOString() })
    expect(urls).toHaveLength(1)
    expect(d1.rows('order_count_cache')).toEqual([
      {
        tenant_id: tenant.tenantId,
        env: 'sandbox',
        day: '2026-12-16',
        status: 'ok',
        attempted_at: T0,
        count: 30,
        counted_at: T0,
      },
    ])
    now.at = T0 + DAY_MS
    const nextDay = steveGet('/order', () => total(31))
    expect((await counter(tenant, 'sandbox', steve())).count).toBe(31)
    expect(nextDay).toHaveLength(1)
  })

  it('lets only one of several parallel requests ask Steve', async () => {
    const { counter } = setup()
    const urls = steveGet('/order', () => total(5))
    const results = await Promise.all([1, 2, 3].map(() => counter(tenant, 'sandbox', steve())))
    expect(urls).toHaveLength(1)
    expect(results.filter((r) => r.source === 'steve' && r.count === 5)).toHaveLength(1)
  })

  it('does not retry a failed refresh the same day and keeps the last good count as stale', async () => {
    const { d1, counter, now } = setup()
    steveGet('/order', () => total(30))
    await counter(tenant, 'sandbox', steve())
    now.at = T0 + DAY_MS
    const urls = steveGet('/order', () => json({}, 400))
    const stale = { count: 30, source: 'steve', countedAt: new Date(T0).toISOString(), stale: true }
    expect(await counter(tenant, 'sandbox', steve())).toEqual(stale)
    expect(await counter(tenant, 'sandbox', steve())).toEqual(stale)
    expect(urls).toHaveLength(1)
    expect(d1.rows('order_count_cache')[0]).toMatchObject({ status: 'failed', day: '2026-12-17', count: 30 })
  })

  it('does not let a delayed claim from yesterday take the day back', async () => {
    const { d1, counter, now } = setup()
    const urls = steveGet('/order', () => total(30))
    await counter(tenant, 'sandbox', steve())
    now.at = T0 - DAY_MS
    expect(await counter(tenant, 'sandbox', steve())).toMatchObject({ count: 30, source: 'steve' })
    expect(urls).toHaveLength(1)
    expect(d1.rows('order_count_cache')[0].day).toBe('2026-12-16')
  })

  it('does not let a refresh that lost its claim overwrite a newer count', async () => {
    const { d1, counter, now } = setup()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    let entered: () => void = () => undefined
    const firstEntered = new Promise<void>((resolve) => (entered = resolve))
    let calls = 0
    steveGet('/order', async () => {
      calls += 1
      if (calls === 1) {
        entered()
        await gate
        return total(10)
      }
      return total(20)
    })
    // A claims yesterday and waits on Steve; B claims today and finishes first.
    now.at = T0 - DAY_MS
    const slow = counter(tenant, 'sandbox', steve())
    await firstEntered
    now.at = T0
    expect((await counter(tenant, 'sandbox', steve())).count).toBe(20)
    release()
    expect(await slow).toEqual({ count: 20, source: 'steve', countedAt: new Date(T0).toISOString() })
    expect(d1.rows('order_count_cache')[0]).toMatchObject({ day: '2026-12-16', status: 'ok', count: 20, counted_at: T0 })
  })

  it('does not let a failed refresh that lost its claim mark the newer one failed', async () => {
    const { d1, counter, now } = setup()
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    let entered: () => void = () => undefined
    const firstEntered = new Promise<void>((resolve) => (entered = resolve))
    let calls = 0
    steveGet('/order', async () => {
      calls += 1
      if (calls === 1) {
        entered()
        await gate
        return json({}, 400)
      }
      return total(20)
    })
    now.at = T0 - DAY_MS
    const slow = counter(tenant, 'sandbox', steve())
    await firstEntered
    now.at = T0
    await counter(tenant, 'sandbox', steve())
    release()
    await slow
    expect(d1.rows('order_count_cache')[0]).toMatchObject({ status: 'ok', count: 20 })
  })

  it('reports an unknown count when the very first refresh fails', async () => {
    const { counter } = setup()
    steveGet('/order', () => json({}, 400))
    expect(await counter(tenant, 'sandbox', steve())).toEqual({ count: 0, source: 'none' })
    expect(await counter(tenant, 'sandbox', steve())).toEqual({ count: 0, source: 'none' })
  })

  it('uses the override without asking Steve or touching the cache', async () => {
    const { d1, counter } = setup()
    expect(await counter({ ...tenant, settings: { ordersOverride: 7 } }, 'sandbox', steve())).toEqual({
      count: 7,
      source: 'override',
    })
    expect(d1.rows('order_count_cache')).toEqual([])
  })

  it('keeps environments apart and defaults to the current time', async () => {
    const d1 = new SqliteD1()
    d1.db.prepare('INSERT INTO tenants (id, created_at) VALUES (?, 0)').run(tenant.tenantId)
    steveGet('/order', () => total(3))
    expect((await createD1OrderCounter(d1.asD1())(tenant, 'sandbox', steve())).count).toBe(3)
    expect(await peekOrderCount(d1.asD1(), tenant, 'prod')).toEqual({ count: 0, source: 'none' })
    expect((await peekOrderCount(d1.asD1(), tenant, 'sandbox')).count).toBe(3)
  })
})

describe('peekOrderCount', () => {
  it('reads the cache without calling Steve, marking an old count stale', async () => {
    const { d1, counter } = setup()
    steveGet('/order', () => total(9))
    await counter(tenant, 'sandbox', steve())
    expect(await peekOrderCount(d1.asD1(), tenant, 'sandbox', T0)).toEqual({
      count: 9,
      source: 'steve',
      countedAt: new Date(T0).toISOString(),
    })
    expect((await peekOrderCount(d1.asD1(), tenant, 'sandbox', T0 + DAY_MS)).stale).toBe(true)
    expect(await peekOrderCount(d1.asD1(), { ...tenant, settings: { ordersOverride: 2 } }, 'sandbox', T0)).toEqual({
      count: 2,
      source: 'override',
    })
  })
})
