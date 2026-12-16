/**
 * Steve request budget. niceshops allows about 10 000 + 100 x orders requests
 * per 14 days per account.
 *
 * The D1 tracker is what the Worker uses: counts per tenant, environment,
 * endpoint and UTC day, summed over the last 14 days (rounded out to whole
 * days, so never under), shared by every isolate.
 * The memory tracker is the fallback when no database is wired (tests, tools
 * run outside the Worker).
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

/**
 * Oldest day bucket still counted at `ms`: the day that holds the moment 14
 * days ago. Its bucket may also hold slightly older requests, so the sum can
 * run up to a day high but never drops a request that is still in the window.
 */
function windowStartDay(ms: number): string {
  return utcDay(ms - BUDGET_WINDOW_MS)
}

/** Counts in D1 (`budget_counts`), one row per tenant, env, endpoint and day. */
export function createD1BudgetTracker(db: D1Database): BudgetTracker {
  return {
    async record(tenantId, env, counts, at = Date.now()) {
      const positive = positiveCounts(counts)
      if (positive.length === 0) return
      const day = utcDay(at)
      const upsert = db.prepare(
        `INSERT INTO budget_counts (tenant_id, env, endpoint, day, count) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (tenant_id, env, endpoint, day) DO UPDATE SET count = count + excluded.count`,
      )
      await db.batch([
        ...positive.map(([endpoint, n]) => upsert.bind(tenantId, env, endpoint, day, n)),
        db
          .prepare('DELETE FROM budget_counts WHERE tenant_id = ?1 AND env = ?2 AND day < ?3')
          .bind(tenantId, env, windowStartDay(at)),
      ])
    },
    async usage(tenantId, env, now = Date.now()) {
      const { results } = await db
        .prepare(
          `SELECT endpoint, SUM(count) AS n, MIN(day) AS first_day FROM budget_counts
           WHERE tenant_id = ?1 AND env = ?2 AND day >= ?3 GROUP BY endpoint ORDER BY endpoint`,
        )
        .bind(tenantId, env, windowStartDay(now))
        .all<{ endpoint: string; n: number; first_day: string }>()
      const byEndpoint: Record<string, number> = {}
      let total = 0
      let first: string | undefined
      for (const row of results) {
        byEndpoint[row.endpoint] = row.n
        total += row.n
        if (first === undefined || row.first_day < first) first = row.first_day
      }
      const usage: BudgetUsage = { total, byEndpoint }
      if (first !== undefined) usage.since = `${first}T00:00:00.000Z`
      return usage
    },
  }
}
