import { describe, expect, it } from 'vitest'

import { BUDGET_WINDOW_MS, DAY_MS, budgetCap, createBudgetTracker, createD1BudgetTracker, utcDay } from '../src/budget.js'
import { SqliteD1 } from './helpers/d1.js'

const T0 = Date.UTC(2026, 11, 1, 10, 30)

describe('budgetCap', () => {
  it('is 10 000 plus 100 per order in the window', () => {
    expect(budgetCap(0)).toBe(10_000)
    expect(budgetCap(25)).toBe(12_500)
    expect(budgetCap(-3)).toBe(10_000)
    expect(budgetCap(2.9)).toBe(10_200)
  })
})

describe('utcDay', () => {
  it('is the UTC calendar day', () => {
    expect(utcDay(Date.UTC(2026, 0, 31, 23, 59))).toBe('2026-01-31')
  })
})

describe('createBudgetTracker (memory)', () => {
  it('sums counts per tenant and env', async () => {
    const tracker = createBudgetTracker()
    await tracker.record('t1', 'prod', { 'GET /order': 2, 'POST token': 1 }, T0)
    await tracker.record('t1', 'prod', { 'GET /order': 1 }, T0 + 1000)
    await tracker.record('t1', 'sandbox', { 'GET /stock': 5 }, T0)
    await tracker.record('t2', 'prod', { 'GET /stock': 7 }, T0)
    expect(await tracker.usage('t1', 'prod', T0 + 2000)).toEqual({
      total: 4,
      byEndpoint: { 'GET /order': 3, 'POST token': 1 },
      since: new Date(T0).toISOString(),
    })
    expect((await tracker.usage('t1', 'sandbox', T0)).total).toBe(5)
  })

  it('ignores empty or zero counts', async () => {
    const tracker = createBudgetTracker()
    await tracker.record('t1', 'prod', {}, T0)
    await tracker.record('t1', 'prod', { 'GET /order': 0 }, T0)
    expect(await tracker.usage('t1', 'prod', T0)).toEqual({ total: 0, byEndpoint: {} })
  })

  it('drops entries older than the 14-day window, also when recording', async () => {
    const tracker = createBudgetTracker()
    await tracker.record('t1', 'prod', { 'GET /order': 9 }, T0)
    await tracker.record('t1', 'prod', { 'GET /order': 1 }, T0 + BUDGET_WINDOW_MS + 1)
    expect((await tracker.usage('t1', 'prod', T0 + 1)).total).toBe(1)
    expect(await tracker.usage('t1', 'prod', T0 + 3 * BUDGET_WINDOW_MS)).toEqual({ total: 0, byEndpoint: {} })
  })

  it('uses the current time by default', async () => {
    const tracker = createBudgetTracker()
    await tracker.record('t1', 'prod', { 'GET /order': 1 })
    expect((await tracker.usage('t1', 'prod')).total).toBe(1)
  })
})

describe('createD1BudgetTracker', () => {
  function setup() {
    const d1 = new SqliteD1()
    for (const id of ['t1', 't2']) d1.db.prepare('INSERT INTO tenants (id, created_at) VALUES (?, 0)').run(id)
    return { d1, tracker: createD1BudgetTracker(d1.asD1()) }
  }

  it('persists counts per tenant, env, endpoint and day and sums the window', async () => {
    const { d1, tracker } = setup()
    await tracker.record('t1', 'prod', { 'GET /order': 2, 'POST token': 1 }, T0)
    await tracker.record('t1', 'prod', { 'GET /order': 3 }, T0 + 1000)
    await tracker.record('t1', 'prod', { 'GET /order': 4 }, T0 + DAY_MS)
    await tracker.record('t1', 'sandbox', { 'GET /stock': 5 }, T0)
    await tracker.record('t2', 'prod', { 'GET /stock': 7 }, T0)
    expect(d1.rows('budget_counts')).toContainEqual({ tenant_id: 't1', env: 'prod', endpoint: 'GET /order', day: '2026-12-01', count: 5 })
    // A second tracker (another isolate) sees the same counts.
    expect(await createD1BudgetTracker(d1.asD1()).usage('t1', 'prod', T0 + DAY_MS)).toEqual({
      total: 10,
      byEndpoint: { 'GET /order': 9, 'POST token': 1 },
      since: '2026-12-01T00:00:00.000Z',
    })
    expect((await tracker.usage('t1', 'sandbox', T0)).total).toBe(5)
    expect((await tracker.usage('t2', 'prod', T0)).total).toBe(7)
  })

  it('keeps a day until every request in it is older than 14 days, then prunes it on record', async () => {
    const { d1, tracker } = setup()
    await tracker.record('t1', 'prod', { 'GET /order': 9 }, T0)
    await tracker.record('t1', 'prod', { 'GET /order': 1 }, T0 + 13 * DAY_MS)
    expect((await tracker.usage('t1', 'prod', T0 + 13 * DAY_MS)).total).toBe(10)
    // A day's bucket can hold a request from its last minute: never drop it early (no undercount).
    expect((await tracker.usage('t1', 'prod', T0 + 14 * DAY_MS)).total).toBe(10)
    expect((await tracker.usage('t1', 'prod', T0 + 15 * DAY_MS)).total).toBe(1)
    await tracker.record('t1', 'prod', { 'GET /order': 1 }, T0 + 14 * DAY_MS)
    expect(d1.rows('budget_counts')).toHaveLength(3)
    await tracker.record('t1', 'prod', { 'GET /order': 1 }, T0 + 15 * DAY_MS)
    expect(d1.rows('budget_counts').map((r) => r.day)).toEqual(['2026-12-14', '2026-12-15', '2026-12-16'])
  })

  it('still counts a request from 23:59 fourteen days ago at 00:01 today', async () => {
    const { tracker } = setup()
    const lateEvening = Date.UTC(2026, 11, 1, 23, 59)
    await tracker.record('t1', 'prod', { 'GET /order': 1 }, lateEvening)
    expect((await tracker.usage('t1', 'prod', Date.UTC(2026, 11, 15, 0, 1))).total).toBe(1)
  })

  it('writes nothing for empty or zero counts and reports an empty window', async () => {
    const { d1, tracker } = setup()
    await tracker.record('t1', 'prod', { 'GET /order': 0 }, T0)
    expect(d1.rows('budget_counts')).toEqual([])
    expect(await tracker.usage('t1', 'prod', T0)).toEqual({ total: 0, byEndpoint: {} })
  })

  it('reports since as the oldest counted day across endpoints and defaults to now', async () => {
    const { tracker } = setup()
    const now = Date.now()
    await tracker.record('t1', 'prod', { 'GET /order': 1 })
    await tracker.record('t1', 'prod', { 'GET /stock': 1 }, now - 2 * DAY_MS)
    await tracker.record('t1', 'prod', { 'GET /zeta': 1 }, now - DAY_MS)
    expect((await tracker.usage('t1', 'prod')).since).toBe(`${utcDay(now - 2 * DAY_MS)}T00:00:00.000Z`)
  })
})
