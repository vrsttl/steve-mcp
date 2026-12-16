/**
 * Tenants: who is calling and which Steve credentials they may use.
 *
 * A TenantResolver turns an incoming request into a tenant (or undefined when
 * the caller is not authenticated). This PR ships only the dev resolver,
 * driven by Worker secrets and a shared bearer token; PR B replaces it with
 * OAuth and encrypted per-tenant storage in D1.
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

/** Load a tenant by id (inside the MCP session, where only the id travels). */
export type TenantLoader = (tenantId: string) => Promise<Tenant | undefined>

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

export interface DevTenantEnv {
  DEV_API_TOKEN?: string
  DEV_TENANT_ID?: string
  DEV_TENANT_ORDERS_PER_14_DAYS?: string
  STEVE_SANDBOX_CLIENT_ID?: string
  STEVE_SANDBOX_CLIENT_SECRET?: string
  STEVE_SANDBOX_SHOP_CODE?: string
  STEVE_PROD_CLIENT_ID?: string
  STEVE_PROD_CLIENT_SECRET?: string
  STEVE_PROD_SHOP_CODE?: string
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function credentialsFrom(
  clientId: string | undefined,
  clientSecret: string | undefined,
  shopCode: string | undefined,
): SteveCredentials | undefined {
  const id = nonEmpty(clientId)
  const secret = nonEmpty(clientSecret)
  const shop = nonEmpty(shopCode)
  return id && secret && shop ? { clientId: id, clientSecret: secret, shopCode: shop } : undefined
}

function parseOrders(raw: string | undefined): TenantSettings {
  const value = nonEmpty(raw)
  const parsed = Number(value)
  return value !== undefined && Number.isInteger(parsed) && parsed >= 0 ? { ordersOverride: parsed } : {}
}

/** The single dev tenant described by Worker secrets. */
export function devTenantFromEnv(env: DevTenantEnv): Tenant {
  const credentials: Tenant['credentials'] = {}
  const sandbox = credentialsFrom(env.STEVE_SANDBOX_CLIENT_ID, env.STEVE_SANDBOX_CLIENT_SECRET, env.STEVE_SANDBOX_SHOP_CODE)
  const prod = credentialsFrom(env.STEVE_PROD_CLIENT_ID, env.STEVE_PROD_CLIENT_SECRET, env.STEVE_PROD_SHOP_CODE)
  if (sandbox) credentials.sandbox = sandbox
  if (prod) credentials.prod = prod
  return {
    tenantId: nonEmpty(env.DEV_TENANT_ID) ?? 'dev',
    credentials,
    settings: parseOrders(env.DEV_TENANT_ORDERS_PER_14_DAYS),
  }
}

/** Compare two secrets without leaking where they differ (hash both, compare all bytes). */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder()
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ])
  const x = new Uint8Array(ha)
  const y = new Uint8Array(hb)
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

const BEARER = 'bearer '

/**
 * Dev resolver: `Authorization: Bearer <DEV_API_TOKEN>` maps to the dev
 * tenant. Without DEV_API_TOKEN it rejects every request.
 */
export function createDevTenantResolver(env: DevTenantEnv): TenantResolver {
  return async (request) => {
    const expected = nonEmpty(env.DEV_API_TOKEN)
    if (expected === undefined) return undefined
    const header = request.headers.get('Authorization') ?? ''
    if (header.slice(0, BEARER.length).toLowerCase() !== BEARER) return undefined
    const presented = header.slice(BEARER.length).trim()
    return (await constantTimeEqual(presented, expected)) ? devTenantFromEnv(env) : undefined
  }
}

export function createDevTenantLoader(env: DevTenantEnv): TenantLoader {
  return async (tenantId) => {
    const tenant = devTenantFromEnv(env)
    return tenant.tenantId === tenantId ? tenant : undefined
  }
}

/** The presented `Authorization: Bearer <token>` value, or undefined. */
export function bearerToken(request: Request): string | undefined {
  const header = request.headers.get('Authorization') ?? ''
  if (header.slice(0, BEARER.length).toLowerCase() !== BEARER) return undefined
  return nonEmpty(header.slice(BEARER.length))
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
