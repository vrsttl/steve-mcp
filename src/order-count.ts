/**
 * Orders per 14 days, which raise the Steve request cap by 100 each.
 *
 * A manual override wins. Otherwise Steve is asked with one date-filtered
 * `GET /order` (page size 1, total count on).
 */

import type { SteveEnv } from '@vrsttl/steve-api-client'

import { DAY_MS } from './budget.js'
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
