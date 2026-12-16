/**
 * Builds the Steve client for one tenant and environment. One client per tool
 * call, so its request counts are exactly that call's (see budget.ts); the
 * OAuth token is shared in memory by every client of this process.
 */

import { createMemoryTokenStore, createSteveClient, type FetchLike, type SteveLogger } from '@vrsttl/steve-api-client'

import { ToolError } from './errors.js'
import type { ReadClient } from './tools/define.js'
import type { ClientFactory } from './tools/registry.js'

export interface ClientFactoryOptions {
  logger?: SteveLogger
  /** Stand-in Steve hosts (tests only, see config.ts). */
  apiOverride?: { baseUrl: string; tokenUrl: string }
  fetch?: FetchLike
  /** Total attempts per call, including the first (client default 3). */
  maxAttempts?: number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/**
 * Token cache shared by every client in this process. The client's
 * own default lives per client, and a client is built per tool call. Keys
 * carry env, client id and token URL, so different credentials never mix.
 */
const isolateTokenStore = createMemoryTokenStore()

export function createClientFactory(options: ClientFactoryOptions = {}): ClientFactory {
  return (tenant, env) => {
    const credentials = tenant.credentials[env]
    if (!credentials) {
      throw new ToolError('no_credentials', 'This account has no Steve credentials for that environment.')
    }
    const client = createSteveClient({
      env,
      clientId: credentials.clientId,
      clientSecret: credentials.clientSecret,
      shopCode: credentials.shopCode,
      tokenStore: isolateTokenStore,
      logger: options.logger,
      fetch: options.fetch,
      maxAttempts: options.maxAttempts,
      sleep: options.sleep,
      baseUrl: options.apiOverride?.baseUrl,
      tokenUrl: options.apiOverride?.tokenUrl,
    })
    // Read tools call GET operations whose shapes are the same in both specs.
    return client as ReadClient
  }
}
