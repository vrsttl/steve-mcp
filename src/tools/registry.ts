/**
 * The tool registry: every tool, declared once, and the one place that runs
 * them (input validation, environment choice, Steve client, budget counting,
 * audit, error mapping). The MCP adapter only translates.
 */

import type { SteveEnv } from '@vrsttl/steve-api-client'

import { noopWriteAudit, type WriteAuditSink } from '../audit-log.js'
import { createBudgetTracker, type BudgetTracker } from '../budget.js'
import { createConfirmationStore, type ConfirmationStore } from '../confirmations.js'
import { ToolError, toToolError, type ToolErrorBody } from '../errors.js'
import { errorKind } from '../logger.js'
import { overrideOnlyCounter, type OrderCounter } from '../order-count.js'
import { createMemoryLocks, type OrderLocks } from '../order-lock.js'
import { resolveSteveEnv, type Tenant } from '../tenant.js'
import { apiBudgetStatus } from './budget-status.js'
import { deliveryDocument, deliveryList } from './deliveries.js'
import { productDraftCreate, productDraftDelete } from './draft-writes.js'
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
import { inboundDeliveryCancel, inboundDeliveryCreate, inboundTrackingUrlAdd } from './inbound-writes.js'
import { productSetMinStock } from './min-stock.js'
import { orderCancel, orderCreate, orderReplace } from './order-writes.js'
import { orderGet, orderList } from './orders.js'
import { productGet, productJournal, productList } from './products.js'
import { deliveryExpenseQuote, deliveryServiceList } from './quotes.js'
import { reportClearingOrders, reportInventoryMovements } from './reports.js'
import { productStockCheck, stockGet } from './stock.js'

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
  productStockCheck,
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
  productSetMinStock,
  productDraftCreate,
  productDraftDelete,
  inboundDeliveryCreate,
  inboundDeliveryCancel,
  inboundTrackingUrlAdd,
  orderCreate,
  orderCancel,
  orderReplace,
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
  orderCount?: OrderCounter
  confirmations?: ConfirmationStore
  writeAudit?: WriteAuditSink
  sleep?: (ms: number) => Promise<void>
  locks?: OrderLocks
}

/** Used when no tracker or store is given (tests). */
const fallbackBudget = createBudgetTracker()
const fallbackConfirmations = createConfirmationStore()
const fallbackLocks = createMemoryLocks()
/** The wait a tool gets when the deps bring none. */
export const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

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

/** Budget counting is best effort too: a storage hiccup must not fail a Steve answer. */
async function safeRecord(budget: BudgetTracker, tenantId: string, env: SteveEnv, counts: Record<string, number>) {
  try {
    await budget.record(tenantId, env, counts)
  } catch (err) {
    // The counts of this call are lost, so usage can be under-reported; say so (error kind only).
    console.warn(JSON.stringify({ level: 'warn', event: 'budget.record_failed', errorKind: errorKind(err) }))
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
  const budget = deps.budget ?? fallbackBudget
  const orderCounter = deps.orderCount ?? overrideOnlyCounter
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
      const orderCount = () => orderCounter(deps.tenant, steveEnv, steve)
      result = await tool.handler(
        {
          steve,
          tenant: deps.tenant,
          env: steveEnv,
          audit,
          budget,
          orderCount,
          confirmations: deps.confirmations ?? fallbackConfirmations,
          writeAudit: deps.writeAudit ?? noopWriteAudit,
          sleep: deps.sleep ?? realSleep,
          locks: deps.locks ?? fallbackLocks,
        },
        input,
      )
    } finally {
      await safeRecord(budget, tenantId, steveEnv, steve.requestCounts())
    }
    await safeAudit(audit, { tool: name, tenantId, env: steveEnv, ok: true })
    return { ok: true, env: steveEnv, result }
  } catch (err) {
    const error = toToolError(err)
    await safeAudit(audit, { tool: name, tenantId, env, ok: false, code: error.code })
    return { ok: false, error: error.toBody() }
  }
}
