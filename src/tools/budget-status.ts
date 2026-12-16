import { z } from 'zod'

import { BUDGET_WINDOW_DAYS, budgetCap } from '../budget.js'
import { envField } from './common.js'
import { defineTool } from './define.js'

const SESSION_NOTE =
  'Counts only the requests this steve-mcp process made within the last 14 days (this session; older requests drop out of the count). Restarting the app starts again at zero, and requests made with the same Steve credentials by other apps or earlier sessions are not included.'

const ORDER_SOURCE_NOTE = {
  override: 'The order count is the number set in STEVE_ORDERS_PER_14D.',
  steve: 'Steve counted the orders once, when first needed in this session. Set STEVE_ORDERS_PER_14D to use your own number.',
  none: 'The order count is not known yet, so the cap assumes no orders. Set STEVE_ORDERS_PER_14D if you know it.',
} as const

export const apiBudgetStatus = defineTool({
  name: 'api_budget_status',
  title: 'Steve request budget',
  description:
    'Shows how many Steve API requests steve-mcp made in this session within the last 14 days, against the 14-day limit (about 10 000 plus 100 per order in the same 14 days). Earlier sessions and other apps using the same Steve credentials are not included. Use it before large lookups.',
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
      scope: 'session',
      note: `${SESSION_NOTE} ${ORDER_SOURCE_NOTE[orders.source]}`,
    }
    if (orders.countedAt !== undefined) answer.ordersCountedAt = orders.countedAt
    if (usage.since !== undefined) answer.countedSince = usage.since
    return answer
  },
})
