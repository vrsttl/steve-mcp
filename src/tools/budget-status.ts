import { z } from 'zod'

import { BUDGET_WINDOW_DAYS, budgetCap } from '../budget.js'
import { envField } from './common.js'
import { defineTool } from './define.js'

export const apiBudgetStatus = defineTool({
  name: 'api_budget_status',
  title: 'Steve request budget',
  description:
    'Shows how many Steve API requests this account has used against its limit (about 10 000 plus 100 per order every 14 days). For now the count covers only the requests made through this server instance since it last started, so the real number can be higher.',
  inputSchema: z.object({ env: envField }),
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  async handler(ctx) {
    const ordersPer14Days = ctx.tenant.settings.ordersPer14Days
    const cap = budgetCap(ordersPer14Days)
    const usage = ctx.budget.usage(ctx.tenant.tenantId, ctx.env)
    const answer: Record<string, unknown> = {
      env: ctx.env,
      windowDays: BUDGET_WINDOW_DAYS,
      ordersPer14Days,
      cap,
      used: usage.total,
      remaining: Math.max(0, cap - usage.total),
      percentUsed: Math.round((usage.total / cap) * 1000) / 10,
      byEndpoint: usage.byEndpoint,
      scope: 'this server instance only',
      note: 'Counted in memory by this server instance since it started; requests from other instances or tools are not included.',
    }
    if (usage.since !== undefined) answer.countedSince = usage.since
    return answer
  },
})
