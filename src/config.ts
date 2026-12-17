/**
 * Local configuration from environment variables. Credentials stay on this
 * device and only ever go to niceshops; error messages and the startup line
 * name variables, environments and shop codes, never client ids or secrets.
 *
 *   STEVE_ENV                     sandbox (default) or prod: the environment of
 *                                 the unprefixed set and the default for tools
 *   STEVE_CLIENT_ID, STEVE_CLIENT_SECRET, STEVE_SHOP_CODE
 *   STEVE_SANDBOX_*, STEVE_PROD_* the same three, per environment (optional)
 *   STEVE_ORDERS_PER_14D          orders per 14 days for the budget (optional)
 *   STEVE_MCP_AUDIT_LOG           absolute path of the write audit log
 *                                 (optional, default ~/.steve-mcp/audit.jsonl)
 *   STEVE_MCP_TEST_API_URL        tests only: a loopback http origin standing
 *                                 in for both Steve hosts
 */

import { isAbsolute } from 'node:path'

import type { SteveEnv } from '@vrsttl/steve-api-client'

import type { SteveCredentials, Tenant } from './tenant.js'

export type EnvVars = Record<string, string | undefined>

export interface LocalConfig {
  defaultEnv: SteveEnv
  credentials: { sandbox?: SteveCredentials; prod?: SteveCredentials }
  ordersPer14Days?: number
  /** Where confirmed writes are logged; unset means the default (see audit-log.ts). */
  auditLogPath?: string
  /** Test-only stand-in for the Steve hosts (loopback http). */
  apiOverride?: { baseUrl: string; tokenUrl: string }
}

export class ConfigError extends Error {
  override name = 'ConfigError'
}

const ENVS: readonly SteveEnv[] = ['sandbox', 'prod']
const ENV_LABEL: Record<SteveEnv, string> = { sandbox: 'sandbox', prod: 'production' }
const FIELDS = [
  ['clientId', 'CLIENT_ID'],
  ['clientSecret', 'CLIENT_SECRET'],
  ['shopCode', 'SHOP_CODE'],
] as const

/** A bundle field the user left empty reaches us as its unexpanded `${user_config.key}` placeholder. */
const UNSET_PLACEHOLDER = /^\$\{user_config\.[^}]+\}$/

/** Trimmed value, or undefined when unset, blank or an unexpanded bundle placeholder. */
function read(vars: EnvVars, name: string): string | undefined {
  const value = vars[name]?.trim()
  return value && !UNSET_PLACEHOLDER.test(value) ? value : undefined
}

function hasAny(vars: EnvVars, prefix: string): boolean {
  return FIELDS.some(([, suffix]) => read(vars, `${prefix}${suffix}`) !== undefined)
}

/** One set of three variables under a prefix: undefined when none is set, an error when only some are. */
function readSet(vars: EnvVars, prefix: string): SteveCredentials | undefined {
  if (!hasAny(vars, prefix)) return undefined
  const values = FIELDS.map(([, suffix]) => read(vars, `${prefix}${suffix}`))
  const missing = FIELDS.filter((_, i) => values[i] === undefined).map(([, suffix]) => `${prefix}${suffix}`)
  if (missing.length > 0) {
    throw new ConfigError(`Incomplete Steve credentials: also set ${missing.join(' and ')}.`)
  }
  const [clientId, clientSecret, shopCode] = values as string[]
  return { clientId, clientSecret, shopCode }
}

function readEnvName(vars: EnvVars): SteveEnv | undefined {
  const value = read(vars, 'STEVE_ENV')
  if (value === undefined) return undefined
  if (value !== 'sandbox' && value !== 'prod') throw new ConfigError('STEVE_ENV must be "sandbox" or "prod".')
  return value
}

function readOrders(vars: EnvVars): number | undefined {
  const value = read(vars, 'STEVE_ORDERS_PER_14D')
  if (value === undefined) return undefined
  const count = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(count)) {
    throw new ConfigError('STEVE_ORDERS_PER_14D must be a whole number of orders, 0 or more.')
  }
  return count
}

function readAuditLogPath(vars: EnvVars): string | undefined {
  const value = read(vars, 'STEVE_MCP_AUDIT_LOG')
  if (value !== undefined && !isAbsolute(value)) {
    throw new ConfigError('STEVE_MCP_AUDIT_LOG must be an absolute file path.')
  }
  return value
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

function readApiOverride(vars: EnvVars): LocalConfig['apiOverride'] {
  const value = read(vars, 'STEVE_MCP_TEST_API_URL')
  if (value === undefined) return undefined
  let url: URL | undefined
  try {
    url = new URL(value)
  } catch {
    url = undefined
  }
  if (url?.protocol !== 'http:' || !LOOPBACK.has(url.hostname)) {
    throw new ConfigError('STEVE_MCP_TEST_API_URL is for tests only and must be an http address on this computer.')
  }
  const origin = url.origin
  return { baseUrl: `${origin}/v2`, tokenUrl: `${origin}/oauth/token` }
}

export function parseConfig(vars: EnvVars): LocalConfig {
  const envName = readEnvName(vars)
  const unprefixedEnv = envName ?? 'sandbox'
  const unprefixedPrefix = `STEVE_${unprefixedEnv.toUpperCase()}_`
  if (hasAny(vars, 'STEVE_') && hasAny(vars, unprefixedPrefix)) {
    throw new ConfigError(
      `Steve ${ENV_LABEL[unprefixedEnv]} credentials are set twice, with both STEVE_* and ${unprefixedPrefix}*. Keep one of them.`,
    )
  }
  const unprefixed = readSet(vars, 'STEVE_')
  const credentials: LocalConfig['credentials'] = {}
  for (const env of ENVS) {
    const prefixed = readSet(vars, `STEVE_${env.toUpperCase()}_`)
    const set = env === unprefixedEnv ? (unprefixed ?? prefixed) : prefixed
    if (set) credentials[env] = set
  }
  if (!credentials.sandbox && !credentials.prod) {
    throw new ConfigError(
      'No Steve credentials are configured. Set STEVE_CLIENT_ID, STEVE_CLIENT_SECRET and STEVE_SHOP_CODE (sandbox by default, STEVE_ENV=prod for production), or the STEVE_SANDBOX_* and STEVE_PROD_* sets.',
    )
  }
  if (envName !== undefined && !credentials[envName]) {
    throw new ConfigError(`STEVE_ENV is "${envName}" but no ${ENV_LABEL[envName]} credentials are set.`)
  }
  const config: LocalConfig = { defaultEnv: envName ?? (credentials.sandbox ? 'sandbox' : 'prod'), credentials }
  const orders = readOrders(vars)
  if (orders !== undefined) config.ordersPer14Days = orders
  const auditLogPath = readAuditLogPath(vars)
  if (auditLogPath !== undefined) config.auditLogPath = auditLogPath
  const apiOverride = readApiOverride(vars)
  if (apiOverride) config.apiOverride = apiOverride
  return config
}

/** One line for stderr at startup: environments, shop codes, default. No ids or secrets. */
export function describeConfig(config: LocalConfig): string {
  const envs = ENVS.filter((env) => config.credentials[env]).map(
    (env) => `${env} (shop ${(config.credentials[env] as SteveCredentials).shopCode})`,
  )
  let line = `steve-mcp: ${envs.join(', ')}; default ${config.defaultEnv}`
  if (config.ordersPer14Days !== undefined) line += `; orders per 14 days set to ${config.ordersPer14Days}`
  return line
}

/** The single local "tenant" the tool registry runs for. */
export function localTenant(config: LocalConfig): Tenant {
  const settings: Tenant['settings'] = {}
  if (config.ordersPer14Days !== undefined) settings.ordersOverride = config.ordersPer14Days
  return { tenantId: 'local', credentials: config.credentials, defaultEnv: config.defaultEnv, settings }
}
