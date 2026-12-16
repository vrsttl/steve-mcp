/**
 * Builds the Steve client for one tenant and environment. One client per tool
 * call, so its request counts are exactly that call's (see budget.ts); the
 * OAuth token is shared through the encrypted KV token store when one is given.
 */

import { createMemoryTokenStore, createSteveClient, type FetchLike, type SteveLogger } from '@vrsttl/steve-api-client'

import type { Keyring } from './crypto.js'
import { ToolError } from './errors.js'
import { createKvTokenStore, type KvLike } from './kv-token-store.js'
import type { ReadClient } from './tools/define.js'
import type { ClientFactory } from './tools/registry.js'

export interface ClientFactoryOptions {
  /** KV namespace and keyring for encrypted cached Steve tokens; per-isolate memory when absent. */
  tokenCache?: { kv: KvLike; keyring: Keyring }
  logger?: SteveLogger
  fetch?: FetchLike
  /** Total attempts per call, including the first (client default 3). */
  maxAttempts?: number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/**
 * Fallback token cache shared by every client in this isolate. The client's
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
    const cache = options.tokenCache
    const client = createSteveClient({
      env,
      clientId: credentials.clientId,
      clientSecret: credentials.clientSecret,
      shopCode: credentials.shopCode,
      tokenStore: cache
        ? createKvTokenStore(
            cache.kv,
            { tenantId: tenant.tenantId, env, clientSecret: credentials.clientSecret },
            { key: cache.keyring.tokenKey(tenant.tenantId) },
          )
        : isolateTokenStore,
      logger: options.logger,
      fetch: options.fetch,
      maxAttempts: options.maxAttempts,
      sleep: options.sleep,
    })
    // Read tools call GET operations whose shapes are the same in both specs.
    return client as ReadClient
  }
}
