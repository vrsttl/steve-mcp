/**
 * The tool registry: every tool, declared once, and the one place that runs
 * them (input validation, environment choice, Steve client, budget counting,
 * audit, error mapping). The MCP and REST adapters only translate.
 */

import type { SteveEnv } from '@vrsttl/steve-api-client'

import { isolateBudget, type BudgetTracker } from '../budget.js'
import { ToolError, toToolError, type ToolErrorBody } from '../errors.js'
import { resolveSteveEnv, type Tenant } from '../tenant.js'
import { apiBudgetStatus } from './budget-status.js'
import { deliveryDocument, deliveryList } from './deliveries.js'
import { noopAudit, type AuditEvent, type AuditSink, type ReadClient, type ToolDefinition } from './define.js'
import {
  brandList,
  countryList,
  manufacturerList,
  packagingList,
  productDraftList,
  productUnitList,
  supplierList,
} from './drafts.js'
import { inboundDeliveryGet, inboundDeliveryList } from './inbound.js'
import { orderGet, orderList } from './orders.js'
import { productGet, productJournal, productList } from './products.js'
import { deliveryExpenseQuote, deliveryServiceList } from './quotes.js'
import { reportClearingOrders, reportInventoryMovements } from './reports.js'
import { stockGet } from './stock.js'

export const TOOLS: readonly ToolDefinition[] = [
  orderGet,
  orderList,
  deliveryList,
  deliveryDocument,
  deliveryExpenseQuote,
  deliveryServiceList,
  stockGet,
  productGet,
  productList,
  productJournal,
  productDraftList,
  supplierList,
  brandList,
  manufacturerList,
  productUnitList,
  countryList,
  packagingList,
  inboundDeliveryList,
  inboundDeliveryGet,
  reportInventoryMovements,
  reportClearingOrders,
  apiBudgetStatus,
]

export function findTool(name: string, tools: readonly ToolDefinition[] = TOOLS): ToolDefinition | undefined {
  return tools.find((tool) => tool.name === name)
}

export type ClientFactory = (tenant: Tenant, env: SteveEnv) => ReadClient

export interface ToolDeps {
  tenant: Tenant
  createClient: ClientFactory
  audit?: AuditSink
  budget?: BudgetTracker
}

/** On success, `env` names the Steve environment that answered. */
export type ToolOutcome = { ok: true; env: SteveEnv; result: unknown } | { ok: false; error: ToolErrorBody }

/** Audit is best effort: a failing sink must not change the tool outcome. */
async function safeAudit(audit: AuditSink, event: AuditEvent): Promise<void> {
  try {
    await audit(event)
  } catch {
    // Deliberately ignored; the audit sink reports its own failures.
  }
}

/** Run one tool for one tenant. Never throws: failures come back as `{ ok: false, error }`. */
export async function runTool(
  name: string,
  rawInput: unknown,
  deps: ToolDeps,
  tools: readonly ToolDefinition[] = TOOLS,
): Promise<ToolOutcome> {
  const audit = deps.audit ?? noopAudit
  const budget = deps.budget ?? isolateBudget
  const tenantId = deps.tenant.tenantId
  const tool = findTool(name, tools)
  if (!tool) {
    const error = new ToolError('unknown_tool', `There is no tool called "${name.slice(0, 64)}".`)
    return { ok: false, error: error.toBody() }
  }
  let env: SteveEnv | undefined
  try {
    const input = tool.inputSchema.parse(rawInput ?? {})
    const steveEnv = resolveSteveEnv(deps.tenant, (input as { env?: SteveEnv }).env)
    env = steveEnv
    const steve = deps.createClient(deps.tenant, steveEnv)
    let result: unknown
    try {
      result = await tool.handler({ steve, tenant: deps.tenant, env: steveEnv, audit, budget }, input)
    } finally {
      budget.record(tenantId, steveEnv, steve.requestCounts())
    }
    await safeAudit(audit, { tool: name, tenantId, env: steveEnv, ok: true })
    return { ok: true, env: steveEnv, result }
  } catch (err) {
    const error = toToolError(err)
    await safeAudit(audit, { tool: name, tenantId, env, ok: false, code: error.code })
    return { ok: false, error: error.toBody() }
  }
}
