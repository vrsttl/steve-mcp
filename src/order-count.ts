/**
 * Orders per 14 days, which raise the Steve request cap by 100 each.
 *
 * STEVE_ORDERS_PER_14D wins. Otherwise Steve is asked with one date-filtered
 * `GET /order` (page size 1, total count on), once per process and
 * environment, the first time the budget is asked for.
 */

import type { SteveEnv } from '@vrsttl/steve-api-client'

import { DAY_MS } from './budget.js'
import type { Tenant } from './tenant.js'
import { notFoundAsUndefined, steveTimestamp } from './tools/common.js'
import type { ReadClient } from './tools/define.js'

export const ORDER_WINDOW_DAYS = 14

export interface OrdersEstimate {
  count: number
  /** override: STEVE_ORDERS_PER_14D; steve: counted by Steve; none: unknown, counted as 0. */
  source: 'override' | 'steve' | 'none'
  /** When Steve counted it (source steve). */
  countedAt?: string
}

export type OrderCounter = (tenant: Tenant, env: SteveEnv, steve: ReadClient) => Promise<OrdersEstimate>

function fromOverride(tenant: Tenant): OrdersEstimate | undefined {
  const value = tenant.settings.ordersOverride
  return value === undefined ? undefined : { count: value, source: 'override' }
}

const NONE: OrdersEstimate = { count: 0, source: 'none' }

/** Never asks Steve: the override, else unknown. */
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

/**
 * Asks Steve at most once per environment for the life of this process.
 * Parallel callers share the one request; a failed count is not kept, so the
 * next call asks again (and is unknown, counted as 0, meanwhile).
 */
export function createSessionOrderCounter(now: () => number = Date.now): OrderCounter {
  const counts = new Map<SteveEnv, Promise<OrdersEstimate>>()
  return async (tenant, env, steve) => {
    const override = fromOverride(tenant)
    if (override) return override
    let pending = counts.get(env)
    if (!pending) {
      const at = now()
      pending = countRecentOrders(steve, at).then(
        (count): OrdersEstimate => ({ count, source: 'steve', countedAt: new Date(at).toISOString() }),
      )
      counts.set(env, pending)
    }
    try {
      return await pending
    } catch {
      if (counts.get(env) === pending) counts.delete(env)
      return NONE
    }
  }
}
