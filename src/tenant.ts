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
  /** Environment used when a call names none (STEVE_ENV). */
  defaultEnv?: SteveEnv
  settings: TenantSettings
}

const ENV_LABEL: Record<SteveEnv, string> = { sandbox: 'sandbox (test)', prod: 'production' }

/**
 * Pick the Steve environment for a call: the requested one if it has
 * credentials, else the configured default, else sandbox when set up, else prod.
 */
export function resolveSteveEnv(tenant: Tenant, requested?: SteveEnv): SteveEnv {
  if (requested !== undefined) {
    if (tenant.credentials[requested]) return requested
    throw new ToolError(
      'no_credentials',
      `steve-mcp has no ${ENV_LABEL[requested]} credentials for Steve. Set STEVE_${requested.toUpperCase()}_CLIENT_ID, STEVE_${requested.toUpperCase()}_CLIENT_SECRET and STEVE_${requested.toUpperCase()}_SHOP_CODE and restart the app, or leave the environment empty.`,
    )
  }
  if (tenant.defaultEnv !== undefined && tenant.credentials[tenant.defaultEnv]) return tenant.defaultEnv
  if (tenant.credentials.sandbox) return 'sandbox'
  if (tenant.credentials.prod) return 'prod'
  throw new ToolError('no_credentials', 'steve-mcp has no Steve credentials. Set STEVE_CLIENT_ID, STEVE_CLIENT_SECRET and STEVE_SHOP_CODE and restart the app.')
}
