/**
 * Tenants: who is calling and which Steve credentials they may use.
 *
 * MCP callers are identified by their OAuth grant (see mcp.ts), REST callers
 * by an API key (createApiKeyTenantResolver). Either way the tenant is loaded
 * fresh from D1 and only for a user who still belongs to it.
 */

import type { SteveEnv } from '@vrsttl/steve-api-client'

import type { Keyring } from './crypto.js'
import { ToolError } from './errors.js'
import { resolveApiKey } from './store/api-keys.js'
import { getUser, loadTenant } from './store/tenants.js'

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

export type TenantResolver = (request: Request) => Promise<Tenant | undefined>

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

const BEARER = 'bearer '

/** The presented `Authorization: Bearer <token>` value, or undefined. */
export function bearerToken(request: Request): string | undefined {
  const header = request.headers.get('Authorization') ?? ''
  // Header values arrive trimmed, so a matching prefix is always followed by a token.
  if (header.slice(0, BEARER.length).toLowerCase() !== BEARER) return undefined
  return header.slice(BEARER.length).trim()
}

/**
 * Load a tenant for a user, fresh from D1. Undefined unless the user still
 * exists and still belongs to that tenant, so a grant or key minted for one
 * tenant never reaches another tenant's credentials.
 */
export async function loadTenantForUser(
  db: D1Database,
  keyring: Keyring,
  userId: string,
  tenantId: string,
): Promise<Tenant | undefined> {
  const user = await getUser(db, userId)
  if (user?.tenantId !== tenantId) return undefined
  return loadTenant(db, keyring, tenantId)
}

/** REST resolver: `Authorization: Bearer smcp_...` (an API key from /settings). */
export function createApiKeyTenantResolver(db: D1Database, keyring: Keyring): TenantResolver {
  return async (request) => {
    const presented = bearerToken(request)
    const owner = presented === undefined ? undefined : await resolveApiKey(db, presented)
    return owner && loadTenantForUser(db, keyring, owner.userId, owner.tenantId)
  }
}
