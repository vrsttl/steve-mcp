import { describe, expect, it } from 'vitest'

import { BUDGET_WINDOW_MS, budgetCap, createBudgetTracker } from '../src/budget.js'

const T0 = Date.UTC(2026, 11, 1)

describe('budgetCap', () => {
  it('is 10 000 plus 100 per order in the window', () => {
    expect(budgetCap(0)).toBe(10_000)
    expect(budgetCap(25)).toBe(12_500)
    expect(budgetCap(-3)).toBe(10_000)
    expect(budgetCap(2.9)).toBe(10_200)
  })
})

describe('createBudgetTracker', () => {
  it('sums counts per tenant and env', () => {
    const tracker = createBudgetTracker()
    tracker.record('t1', 'prod', { 'GET /order': 2, 'POST token': 1 }, T0)
    tracker.record('t1', 'prod', { 'GET /order': 1 }, T0 + 1000)
    tracker.record('t1', 'sandbox', { 'GET /stock': 5 }, T0)
    tracker.record('t2', 'prod', { 'GET /stock': 7 }, T0)
    expect(tracker.usage('t1', 'prod', T0 + 2000)).toEqual({
      total: 4,
      byEndpoint: { 'GET /order': 3, 'POST token': 1 },
      since: new Date(T0).toISOString(),
    })
    expect(tracker.usage('t1', 'sandbox', T0).total).toBe(5)
  })

  it('ignores empty or zero counts', () => {
    const tracker = createBudgetTracker()
    tracker.record('t1', 'prod', {}, T0)
    tracker.record('t1', 'prod', { 'GET /order': 0 }, T0)
    expect(tracker.usage('t1', 'prod', T0)).toEqual({ total: 0, byEndpoint: {} })
  })

  it('drops entries older than the 14-day window', () => {
    const tracker = createBudgetTracker()
    tracker.record('t1', 'prod', { 'GET /order': 9 }, T0)
    tracker.record('t1', 'prod', { 'GET /order': 1 }, T0 + BUDGET_WINDOW_MS)
    expect(tracker.usage('t1', 'prod', T0 + BUDGET_WINDOW_MS + 1).total).toBe(1)
    expect(tracker.usage('t1', 'prod', T0 + 3 * BUDGET_WINDOW_MS)).toEqual({ total: 0, byEndpoint: {} })
  })

  it('prunes expired entries when recording', () => {
    const tracker = createBudgetTracker()
    tracker.record('t1', 'prod', { 'GET /order': 9 }, T0)
    tracker.record('t1', 'prod', { 'GET /order': 1 }, T0 + BUDGET_WINDOW_MS + 1)
    // Asking about an earlier moment no longer sees the pruned entry.
    expect(tracker.usage('t1', 'prod', T0 + 1).total).toBe(1)
  })

  it('uses the current time by default', () => {
    const tracker = createBudgetTracker()
    tracker.record('t1', 'prod', { 'GET /order': 1 })
    expect(tracker.usage('t1', 'prod').total).toBe(1)
  })
})
