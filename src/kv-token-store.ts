/**
 * Steve OAuth token cache in Workers KV, shared across isolates.
 *
 * Keys are scoped per tenant and Steve environment; the client's own key
 * (`<env>:<clientId>@<tokenUrl>`) is hashed together with the client secret,
 * so no client id shows in KV and a token of earlier credentials (same client
 * id, rotated secret) is never read again, even if it was written late.
 * Values are AES-GCM encrypted with the tenant's token key and bound to their
 * KV key, so neither another tenant's key nor a copied value opens them.
 */

import type { SteveEnv, StoredToken, TokenStore } from '@vrsttl/steve-api-client'

import { decryptJson, encryptJson, sha256Hex } from './crypto.js'

/** The slice of KVNamespace this store uses. */
export interface KvLike {
  get(key: string, type: 'text'): Promise<string | null>
  put(key: string, value: string, options?: { expiration?: number }): Promise<void>
  delete(key: string): Promise<void>
  list(options: { prefix: string; cursor?: string }): Promise<{
    keys: Array<{ name: string }>
    list_complete: boolean
    cursor?: string
  }>
}

export interface TokenScope {
  tenantId: string
  env: SteveEnv
  /** The client secret the tokens are issued for. */
  clientSecret: string
}

/** KV rejects an expiration less than 60 seconds in the future. */
export const KV_MIN_TTL_SECONDS = 60

/** Every cached token of one tenant starts with this. */
export function tenantTokenPrefix(tenantId: string): string {
  return `steve-token:${encodeURIComponent(tenantId)}:`
}

export async function kvTokenKey(scope: TokenScope, key: string): Promise<string> {
  return `${tenantTokenPrefix(scope.tenantId)}${scope.env}:${await sha256Hex(`${key}\n${scope.clientSecret}`)}`
}

function isStoredToken(value: unknown): value is StoredToken {
  if (typeof value !== 'object' || value === null) return false
  const { accessToken, expiresAt } = value as Partial<StoredToken>
  return typeof accessToken === 'string' && accessToken.length > 0 && typeof expiresAt === 'number' && Number.isFinite(expiresAt)
}

export interface KvTokenStoreOptions {
  /** The tenant's token key (`keyring.tokenKey(tenantId)`). */
  key: Promise<CryptoKey>
  now?: () => number
}

export function createKvTokenStore(kv: KvLike, scope: TokenScope, options: KvTokenStoreOptions): TokenStore {
  const now = options.now ?? Date.now
  return {
    async get(key) {
      const kvKey = await kvTokenKey(scope, key)
      const payload = await kv.get(kvKey, 'text')
      if (payload === null) return undefined
      let value: unknown
      try {
        value = await decryptJson(await options.key, payload, kvKey)
      } catch {
        // Written under another key, or tampered with: treat as a miss.
        return undefined
      }
      return isStoredToken(value) ? { accessToken: value.accessToken, expiresAt: value.expiresAt } : undefined
    },
    async set(key, token) {
      const expiration = Math.floor(token.expiresAt / 1000)
      // A token this close to expiry is refreshed before reuse anyway.
      if (expiration < Math.ceil(now() / 1000) + KV_MIN_TTL_SECONDS) return
      const kvKey = await kvTokenKey(scope, key)
      const value = await encryptJson(await options.key, { accessToken: token.accessToken, expiresAt: token.expiresAt }, kvKey)
      await kv.put(kvKey, value, { expiration })
    },
    async delete(key) {
      await kv.delete(await kvTokenKey(scope, key))
    },
  }
}

/** Remove every cached Steve token of a tenant (account deletion, credential change). */
export async function deleteTenantTokens(kv: KvLike, tenantId: string): Promise<number> {
  let cursor: string | undefined
  let deleted = 0
  do {
    const page = await kv.list({ prefix: tenantTokenPrefix(tenantId), cursor })
    await Promise.all(page.keys.map((k) => kv.delete(k.name)))
    deleted += page.keys.length
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor !== undefined)
  return deleted
}
