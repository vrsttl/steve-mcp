/**
 * Steve request budget. niceshops allows about 10 000 + 100 x orders requests
 * per 14 days per account.
 *
 * This tracker keeps counts in memory, per Worker isolate: it starts at zero
 * whenever an isolate starts and does not see other isolates, so it
 * undercounts. PR B persists the counts to D1.
 */

import type { SteveEnv } from '@vrsttl/steve-api-client'

export const BUDGET_WINDOW_DAYS = 14
export const BUDGET_WINDOW_MS = BUDGET_WINDOW_DAYS * 24 * 60 * 60 * 1000
export const BUDGET_BASE_REQUESTS = 10_000
export const BUDGET_REQUESTS_PER_ORDER = 100

export function budgetCap(ordersPer14Days: number): number {
  return BUDGET_BASE_REQUESTS + BUDGET_REQUESTS_PER_ORDER * Math.max(0, Math.floor(ordersPer14Days))
}

export interface BudgetUsage {
  total: number
  byEndpoint: Record<string, number>
  /** Oldest request still in the window that this instance saw. */
  since?: string
}

export interface BudgetTracker {
  /** Add one call's request counts (the client's `requestCounts()`). */
  record(tenantId: string, env: SteveEnv, counts: Record<string, number>, at?: number): void
  usage(tenantId: string, env: SteveEnv, now?: number): BudgetUsage
}

interface Entry {
  at: number
  counts: Record<string, number>
}

export function createBudgetTracker(): BudgetTracker {
  const entries = new Map<string, Entry[]>()
  const keyOf = (tenantId: string, env: SteveEnv) => `${env}\u0000${tenantId}`
  const liveEntries = (key: string, now: number) => {
    const live = (entries.get(key) ?? []).filter((e) => e.at > now - BUDGET_WINDOW_MS)
    entries.set(key, live)
    return live
  }

  return {
    record(tenantId, env, counts, at = Date.now()) {
      const positive = Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0))
      if (Object.keys(positive).length === 0) return
      liveEntries(keyOf(tenantId, env), at).push({ at, counts: positive })
    },
    usage(tenantId, env, now = Date.now()) {
      const live = liveEntries(keyOf(tenantId, env), now)
      const byEndpoint: Record<string, number> = {}
      let total = 0
      for (const entry of live) {
        for (const [endpoint, n] of Object.entries(entry.counts)) {
          byEndpoint[endpoint] = (byEndpoint[endpoint] ?? 0) + n
          total += n
        }
      }
      const usage: BudgetUsage = { total, byEndpoint }
      if (live.length > 0) usage.since = new Date(live[0].at).toISOString()
      return usage
    },
  }
}

/** Shared by every request this isolate serves (see the note at the top). */
export const isolateBudget: BudgetTracker = createBudgetTracker()
