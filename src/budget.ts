/**
 * Steve request budget. niceshops allows about 10 000 + 100 x orders requests
 * per 14 days per account.
 *
 * Counts live in memory, per process.
 */

import type { SteveEnv } from '@vrsttl/steve-api-client'

export const BUDGET_WINDOW_DAYS = 14
export const DAY_MS = 24 * 60 * 60 * 1000
export const BUDGET_WINDOW_MS = BUDGET_WINDOW_DAYS * DAY_MS
export const BUDGET_BASE_REQUESTS = 10_000
export const BUDGET_REQUESTS_PER_ORDER = 100

export function budgetCap(ordersPer14Days: number): number {
  return BUDGET_BASE_REQUESTS + BUDGET_REQUESTS_PER_ORDER * Math.max(0, Math.floor(ordersPer14Days))
}

/** `YYYY-MM-DD` of a moment, in UTC. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export interface BudgetUsage {
  total: number
  byEndpoint: Record<string, number>
  /** Start of the oldest counted request still in the window. */
  since?: string
}

export interface BudgetTracker {
  /** Add one call's request counts (the client's `requestCounts()`). */
  record(tenantId: string, env: SteveEnv, counts: Record<string, number>, at?: number): Promise<void>
  usage(tenantId: string, env: SteveEnv, now?: number): Promise<BudgetUsage>
}

function positiveCounts(counts: Record<string, number>): Array<[string, number]> {
  return Object.entries(counts).filter(([, n]) => n > 0)
}

interface Entry {
  at: number
  counts: Record<string, number>
}

/** Per-isolate counts in memory; starts at zero and does not see other isolates. */
export function createBudgetTracker(): BudgetTracker {
  const entries = new Map<string, Entry[]>()
  const keyOf = (tenantId: string, env: SteveEnv) => `${env}\u0000${tenantId}`
  const liveEntries = (key: string, now: number) => {
    const live = (entries.get(key) ?? []).filter((e) => e.at > now - BUDGET_WINDOW_MS)
    entries.set(key, live)
    return live
  }

  return {
    async record(tenantId, env, counts, at = Date.now()) {
      const positive = positiveCounts(counts)
      if (positive.length === 0) return
      liveEntries(keyOf(tenantId, env), at).push({ at, counts: Object.fromEntries(positive) })
    },
    async usage(tenantId, env, now = Date.now()) {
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
