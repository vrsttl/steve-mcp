import { z } from 'zod'

import { BUDGET_WINDOW_DAYS, budgetCap } from '../budget.js'
import { envField } from './common.js'
import { defineTool } from './define.js'

const ORDER_SOURCE_NOTE = {
  override: 'The order count is the number set by hand in settings.',
  steve: 'The order count comes from Steve and is refreshed once a day.',
  none: 'The order count is not known yet, so the cap assumes no orders. Set it in settings if you know it.',
} as const

export const apiBudgetStatus = defineTool({
  name: 'api_budget_status',
  title: 'Steve request budget',
  description:
    'Shows how many Steve API requests this account made through this server in the last 14 days, against its limit (about 10 000 plus 100 per order in the same 14 days). Requests made with the same Steve credentials by other apps are not included. Use it before large lookups.',
  inputSchema: z.object({ env: envField }),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(ctx) {
    const orders = await ctx.orderCount()
    const cap = budgetCap(orders.count)
    const usage = await ctx.budget.usage(ctx.tenant.tenantId, ctx.env)
    const answer: Record<string, unknown> = {
      env: ctx.env,
      windowDays: BUDGET_WINDOW_DAYS,
      ordersPer14Days: orders.count,
      ordersSource: orders.source,
      cap,
      used: usage.total,
      remaining: Math.max(0, cap - usage.total),
      percentUsed: Math.round((usage.total / cap) * 1000) / 10,
      byEndpoint: usage.byEndpoint,
      note: `Counts requests this server made for this account; other apps using the same Steve credentials are not included. ${ORDER_SOURCE_NOTE[orders.source]}`,
    }
    if (orders.countedAt !== undefined) answer.ordersCountedAt = orders.countedAt
    if (orders.stale) answer.ordersStale = true
    if (usage.since !== undefined) answer.countedSince = usage.since
    return answer
  },
})
