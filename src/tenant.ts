/**
 * The operator's Steve credentials, per environment, and how a tool call
 * picks its environment.
 */

import type { SteveEnv } from '@vrsttl/steve-api-client'

import { ToolError } from './errors.js'

export interface SteveCredentials {
  clientId: string
  clientSecret: string
  shopCode: string
}

export interface TenantSettings {
  /** Orders per 14 days set by hand; replaces the count from Steve (see order-count.ts). */
  ordersOverride?: number
}

export interface Tenant {
  tenantId: string
  credentials: { sandbox?: SteveCredentials; prod?: SteveCredentials }
  settings: TenantSettings
}

const ENV_LABEL: Record<SteveEnv, string> = { sandbox: 'sandbox (test)', prod: 'production' }

/**
 * Pick the Steve environment for a call: the requested one if the tenant has
 * credentials for it, else sandbox when set up, else prod.
 */
export function resolveSteveEnv(tenant: Tenant, requested?: SteveEnv): SteveEnv {
  if (requested !== undefined) {
    if (tenant.credentials[requested]) return requested
    throw new ToolError(
      'no_credentials',
      `This account has no ${ENV_LABEL[requested]} credentials for Steve. Ask an administrator to add them, or leave the environment empty.`,
    )
  }
  if (tenant.credentials.sandbox) return 'sandbox'
  if (tenant.credentials.prod) return 'prod'
  throw new ToolError('no_credentials', 'This account has no Steve credentials yet. Ask an administrator to add them.')
}
