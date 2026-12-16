/**
 * Steve OAuth token cache in Workers KV, shared across isolates. Keys are
 * scoped per tenant and Steve environment, on top of the client's own key
 * (`<env>:<clientId>@<tokenUrl>`), so tenants never share a token.
 */

import type { SteveEnv, StoredToken, TokenStore } from '@vrsttl/steve-api-client'

/** The slice of KVNamespace this store uses. */
export interface KvLike {
  get(key: string, type: 'json'): Promise<unknown>
  put(key: string, value: string, options?: { expiration?: number }): Promise<void>
  delete(key: string): Promise<void>
}

export interface TokenScope {
  tenantId: string
  env: SteveEnv
}

/** KV rejects an expiration less than 60 seconds in the future. */
export const KV_MIN_TTL_SECONDS = 60

export function kvTokenKey(scope: TokenScope, key: string): string {
  return `steve-token:${encodeURIComponent(scope.tenantId)}:${scope.env}:${key}`
}

function isStoredToken(value: unknown): value is StoredToken {
  if (typeof value !== 'object' || value === null) return false
  const { accessToken, expiresAt } = value as Partial<StoredToken>
  return typeof accessToken === 'string' && accessToken.length > 0 && typeof expiresAt === 'number' && Number.isFinite(expiresAt)
}

export function createKvTokenStore(kv: KvLike, scope: TokenScope, now: () => number = Date.now): TokenStore {
  return {
    async get(key) {
      const value = await kv.get(kvTokenKey(scope, key), 'json')
      return isStoredToken(value) ? { accessToken: value.accessToken, expiresAt: value.expiresAt } : undefined
    },
    async set(key, token) {
      const expiration = Math.floor(token.expiresAt / 1000)
      // A token this close to expiry is refreshed before reuse anyway.
      if (expiration < Math.ceil(now() / 1000) + KV_MIN_TTL_SECONDS) return
      const value = JSON.stringify({ accessToken: token.accessToken, expiresAt: token.expiresAt })
      await kv.put(kvTokenKey(scope, key), value, { expiration })
    },
    delete(key) {
      return kv.delete(kvTokenKey(scope, key))
    },
  }
}
