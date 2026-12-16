/**
 * REST API keys. A key is `smcp_` plus 32 random bytes, shown once when it is
 * created; D1 keeps only its SHA-256 hash and a short prefix to recognise it.
 */

import { randomToken, sha256Hex } from '../crypto.js'

export const API_KEY_PREFIX = 'smcp_'
const MAX_NAME_LENGTH = 60
/** last_used_at is refreshed at most this often, to keep writes down. */
const TOUCH_INTERVAL_MS = 60 * 60 * 1000

export interface ApiKeySummary {
  id: string
  name: string
  prefix: string
  createdAt: number
  lastUsedAt?: number
}

export interface ApiKeyOwner {
  tenantId: string
  userId: string
}

/** A trimmed key name, defaulting when empty and capped in length. */
export function apiKeyName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH) : ''
  return name || 'API key'
}

export async function createApiKey(
  db: D1Database,
  owner: ApiKeyOwner,
  name: string,
  now: number = Date.now(),
): Promise<{ id: string; key: string }> {
  const key = `${API_KEY_PREFIX}${randomToken()}`
  const id = `key_${randomToken(12)}`
  await db
    .prepare(
      `INSERT INTO api_keys (id, tenant_id, user_id, name, key_hash, prefix, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
    )
    .bind(id, owner.tenantId, owner.userId, apiKeyName(name), await sha256Hex(key), key.slice(0, API_KEY_PREFIX.length + 6), now)
    .run()
  return { id, key }
}

export async function listApiKeys(db: D1Database, tenantId: string): Promise<ApiKeySummary[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name, prefix, created_at, last_used_at FROM api_keys
       WHERE tenant_id = ?1 AND revoked_at IS NULL ORDER BY created_at, id`,
    )
    .bind(tenantId)
    .all<{ id: string; name: string; prefix: string; created_at: number; last_used_at: number | null }>()
  return results.map((row) => {
    const summary: ApiKeySummary = { id: row.id, name: row.name, prefix: row.prefix, createdAt: row.created_at }
    if (row.last_used_at !== null) summary.lastUsedAt = row.last_used_at
    return summary
  })
}

/** Revoke one of the tenant's keys; false when it is not theirs or already revoked. */
export async function revokeApiKey(db: D1Database, tenantId: string, id: string, now: number = Date.now()): Promise<boolean> {
  const result = await db
    .prepare('UPDATE api_keys SET revoked_at = ?3 WHERE id = ?1 AND tenant_id = ?2 AND revoked_at IS NULL')
    .bind(id, tenantId, now)
    .run()
  return result.meta.changes === 1
}

/** The owner of a presented key, or undefined for an unknown or revoked one. */
export async function resolveApiKey(db: D1Database, presented: string, now: number = Date.now()): Promise<ApiKeyOwner | undefined> {
  if (!presented.startsWith(API_KEY_PREFIX)) return undefined
  const row = await db
    .prepare('SELECT id, tenant_id, user_id, last_used_at FROM api_keys WHERE key_hash = ?1 AND revoked_at IS NULL')
    .bind(await sha256Hex(presented))
    .first<{ id: string; tenant_id: string; user_id: string; last_used_at: number | null }>()
  if (!row) return undefined
  if (row.last_used_at === null || row.last_used_at < now - TOUCH_INTERVAL_MS) {
    try {
      await db.prepare('UPDATE api_keys SET last_used_at = ?2 WHERE id = ?1').bind(row.id, now).run()
    } catch {
      // Display-only field: a failed refresh must not reject a valid key; the next request retries.
    }
  }
  return { tenantId: row.tenant_id, userId: row.user_id }
}
