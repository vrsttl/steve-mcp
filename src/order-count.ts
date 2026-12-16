/**
 * Orders per 14 days, which raise the Steve request cap by 100 each.
 *
 * A manual override in settings wins. Otherwise Steve is asked with one
 * date-filtered `GET /order` (page size 1, total count on), at most once per
 * tenant, environment and UTC day: the day's attempt is claimed in D1 first,
 * so parallel requests do not all ask. A failed attempt keeps the last good
 * count until the next day.
 */

import type { SteveEnv } from '@vrsttl/steve-api-client'

import { DAY_MS, utcDay } from './budget.js'
import type { Tenant } from './tenant.js'
import { notFoundAsUndefined, steveTimestamp } from './tools/common.js'
import type { ReadClient } from './tools/define.js'

export const ORDER_WINDOW_DAYS = 14

export interface OrdersEstimate {
  count: number
  /** override: set by hand; steve: counted by Steve; none: unknown, counted as 0. */
  source: 'override' | 'steve' | 'none'
  /** When Steve counted it (source steve). */
  countedAt?: string
  /** The count is older than today because today's refresh failed or is running. */
  stale?: boolean
}

export type OrderCounter = (tenant: Tenant, env: SteveEnv, steve: ReadClient) => Promise<OrdersEstimate>

function fromOverride(tenant: Tenant): OrdersEstimate | undefined {
  const value = tenant.settings.ordersOverride
  return value === undefined ? undefined : { count: value, source: 'override' }
}

const NONE: OrdersEstimate = { count: 0, source: 'none' }

/** Without a database: the override, else unknown. */
export const overrideOnlyCounter: OrderCounter = async (tenant) => fromOverride(tenant) ?? NONE

/** Ask Steve how many orders were placed in the last 14 days. */
export async function countRecentOrders(steve: ReadClient, now: number): Promise<number> {
  const result = await notFoundAsUndefined(() =>
    steve.api.GET('/order', {
      params: {
        query: {
          'filter[shopCode]': steve.shopCode,
          'filter[orderDateFrom]': steveTimestamp(now - ORDER_WINDOW_DAYS * DAY_MS),
          paginationMode: 'totalCount',
          pageSize: 1,
        },
      },
    }),
  )
  if (result === undefined || result.response.status === 404) return 0
  const total = result.data?.pagination?.totalCount
  if (typeof total !== 'number' || !Number.isInteger(total) || total < 0) {
    throw new Error('Steve did not return an order total')
  }
  return total
}

interface CacheRow {
  count: number | null
  counted_at: number | null
}

function fromCache(row: CacheRow | null, today: string): OrdersEstimate {
  if (row === null || row.counted_at === null) return NONE
  const estimate: OrdersEstimate = {
    count: row.count as number,
    source: 'steve',
    countedAt: new Date(row.counted_at).toISOString(),
  }
  if (utcDay(row.counted_at) !== today) estimate.stale = true
  return estimate
}

async function readCache(db: D1Database, tenantId: string, env: SteveEnv): Promise<CacheRow | null> {
  return db
    .prepare('SELECT count, counted_at FROM order_count_cache WHERE tenant_id = ?1 AND env = ?2')
    .bind(tenantId, env)
    .first<CacheRow>()
}

/** The cached estimate only, never a Steve call (for pages that must stay fast). */
export async function peekOrderCount(db: D1Database, tenant: Tenant, env: SteveEnv, now = Date.now()): Promise<OrdersEstimate> {
  return fromOverride(tenant) ?? fromCache(await readCache(db, tenant.tenantId, env), utcDay(now))
}

/** Only the request that still holds the claim may finish it; a newer claim wins. */
const OWNS_CLAIM = 'tenant_id = ?1 AND env = ?2 AND day = ?3 AND attempted_at = ?4'

export function createD1OrderCounter(db: D1Database, now: () => number = Date.now): OrderCounter {
  return async (tenant, env, steve) => {
    const override = fromOverride(tenant)
    if (override) return override
    const at = now()
    const today = utcDay(at)
    // Claim today's refresh; RETURNING yields a row only for the request that claims it.
    // Days only move forward, so a delayed claim from yesterday cannot take the row back.
    const claimed = await db
      .prepare(
        `INSERT INTO order_count_cache (tenant_id, env, day, status, attempted_at) VALUES (?1, ?2, ?3, 'pending', ?4)
         ON CONFLICT (tenant_id, env) DO UPDATE SET day = excluded.day, status = 'pending', attempted_at = excluded.attempted_at
         WHERE order_count_cache.day < excluded.day
         RETURNING count, counted_at`,
      )
      .bind(tenant.tenantId, env, today, at)
      .first<CacheRow>()
    if (claimed === null) return fromCache(await readCache(db, tenant.tenantId, env), today)
    let count: number
    try {
      count = await countRecentOrders(steve, at)
    } catch {
      await db
        .prepare(`UPDATE order_count_cache SET status = 'failed' WHERE ${OWNS_CLAIM}`)
        .bind(tenant.tenantId, env, today, at)
        .run()
      // Any earlier count is from a previous day, so fromCache marks it stale.
      return fromCache(claimed, today)
    }
    const saved = await db
      .prepare(
        `UPDATE order_count_cache SET status = 'ok', count = ?5, counted_at = ?4 WHERE ${OWNS_CLAIM}`,
      )
      .bind(tenant.tenantId, env, today, at, count)
      .run()
    // A newer claim took over while Steve answered: its row is the current estimate.
    if (saved.meta.changes !== 1) return fromCache(await readCache(db, tenant.tenantId, env), utcDay(now()))
    return { count, source: 'steve', countedAt: new Date(at).toISOString() }
  }
}
