/**
 * Tool definition shape. Each tool is declared once (name, operator-facing
 * description, zod input schema, MCP annotations, handler) and the adapters
 * expose it over MCP without adding logic.
 */

import type { SteveClient, SteveEnv } from '@vrsttl/steve-api-client'
import type { z } from 'zod'

import type { WriteAuditSink } from '../audit-log.js'
import type { BudgetTracker } from '../budget.js'
import type { ConfirmationStore } from '../confirmations.js'
import type { OrdersEstimate } from '../order-count.js'
import type { OrderLocks } from '../order-lock.js'
import type { Tenant } from '../tenant.js'

/**
 * Read tools are typed against the production path types: every GET they call
 * is identical in the sandbox spec (only sandbox stock-add differs).
 */
export type ReadClient = SteveClient<'prod'>

export interface AuditEvent {
  tool: string
  tenantId: string
  env?: SteveEnv
  ok: boolean
  code?: string
}

/** Audit hook for writes in later phases; a no-op for the read tools here. */
export type AuditSink = (event: AuditEvent) => void | Promise<void>

export const noopAudit: AuditSink = () => undefined

export interface ToolContext {
  steve: ReadClient
  tenant: Tenant
  env: SteveEnv
  audit: AuditSink
  budget: BudgetTracker
  /** Orders per 14 days for this tenant and environment (may ask Steve, once a day). */
  orderCount(): Promise<OrdersEstimate>
  /** Pending previews of write tools (see confirmations.ts). */
  confirmations: ConfirmationStore
  /** The local audit log of confirmed writes. */
  writeAudit: WriteAuditSink
  /** Waits between read-backs (order_replace polls a cancel). */
  sleep(ms: number): Promise<void>
  /** Locks per order number, shared with other steve-mcp processes on this computer. */
  locks: OrderLocks
}

/** MCP tool annotations (hints for clients, not enforcement). */
export interface ToolAnnotations {
  readOnlyHint: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

export const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
}

export interface ToolDefinition<S extends z.ZodObject = z.ZodObject> {
  name: string
  title: string
  /** Written for non-technical operators: what it answers and when to use it. */
  description: string
  inputSchema: S
  annotations: ToolAnnotations
  handler(ctx: ToolContext, input: z.output<S>): Promise<unknown>
}

export function defineTool<S extends z.ZodObject>(def: ToolDefinition<S>): ToolDefinition<S> {
  return def
}

/** A file a tool returns (MCP sends it as an embedded resource). */
export interface ToolFile {
  name: string
  mimeType: string
  sizeBytes: number
  base64: string
}

export function isFileResult(result: unknown): result is { file: ToolFile } {
  if (typeof result !== 'object' || result === null) return false
  const file = (result as { file?: Partial<ToolFile> }).file
  return typeof file?.base64 === 'string' && typeof file.mimeType === 'string' && typeof file.name === 'string'
}
