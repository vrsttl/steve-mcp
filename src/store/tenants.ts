/**
 * Tenants, users and their Steve credentials in D1.
 *
 * v1: one user per tenant, created at the first sign-in. A user row carries
 * its tenant, so several users per tenant only need more user rows.
 * Credentials are AES-GCM ciphertext under the tenant's key and bound to
 * their row; they are decrypted fresh on every load.
 */

import type { SteveEnv } from '@vrsttl/steve-api-client'

import { decryptJson, encryptJson, randomToken, type Keyring } from '../crypto.js'
import type { SteveCredentials, Tenant } from '../tenant.js'

export interface User {
  id: string
  email: string
  tenantId: string
}

interface UserRow {
  id: string
  email: string
  tenant_id: string
}

const MAX_EMAIL_LENGTH = 254
const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/

/** Lower-cased, trimmed email, or undefined when it does not look like one. */
export function normalizeEmail(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const email = raw.trim().toLowerCase()
  return email.length <= MAX_EMAIL_LENGTH && EMAIL.test(email) ? email : undefined
}

function toUser(row: UserRow | null): User | undefined {
  return row ? { id: row.id, email: row.email, tenantId: row.tenant_id } : undefined
}

export async function findUserByEmail(db: D1Database, email: string): Promise<User | undefined> {
  return toUser(await db.prepare('SELECT id, email, tenant_id FROM users WHERE email = ?1').bind(email).first<UserRow>())
}

export async function getUser(db: D1Database, userId: string): Promise<User | undefined> {
  return toUser(await db.prepare('SELECT id, email, tenant_id FROM users WHERE id = ?1').bind(userId).first<UserRow>())
}

/** The user for a verified email; a new tenant and user on the first sign-in. */
export async function signInUser(db: D1Database, email: string, now: number = Date.now()): Promise<User> {
  const existing = await findUserByEmail(db, email)
  if (existing) return existing
  const tenantId = `ten_${randomToken(16)}`
  const userId = `usr_${randomToken(16)}`
  try {
    await db.batch([
      db.prepare('INSERT INTO tenants (id, created_at) VALUES (?1, ?2)').bind(tenantId, now),
      db
        .prepare("INSERT INTO users (id, email, tenant_id, role, created_at) VALUES (?1, ?2, ?3, 'owner', ?4)")
        .bind(userId, email, tenantId, now),
    ])
  } catch (err) {
    // A parallel first sign-in with the same email won the race: use its user.
    const winner = await findUserByEmail(db, email)
    if (winner) return winner
    throw err
  }
  return { id: userId, email, tenantId }
}

function credentialAad(tenantId: string, env: SteveEnv): string {
  return `tenant_credentials:${tenantId}:${env}`
}

/**
 * Load a tenant with decrypted credentials. A row that no longer decrypts
 * (master key changed, tampering) counts as not set up, so the user is asked
 * to enter the credentials again instead of the server failing.
 */
export async function loadTenant(db: D1Database, keyring: Keyring, tenantId: string): Promise<Tenant | undefined> {
  const row = await db
    .prepare('SELECT id, orders_override FROM tenants WHERE id = ?1')
    .bind(tenantId)
    .first<{ id: string; orders_override: number | null }>()
  if (!row) return undefined
  const { results } = await db
    .prepare('SELECT env, ciphertext FROM tenant_credentials WHERE tenant_id = ?1')
    .bind(tenantId)
    .all<{ env: SteveEnv; ciphertext: string }>()
  const key = await keyring.credentialKey(tenantId)
  const credentials: Tenant['credentials'] = {}
  for (const cred of results) {
    try {
      // Authenticated encryption bound to this row: only saveCredentials can have written it.
      const value = (await decryptJson(key, cred.ciphertext, credentialAad(tenantId, cred.env))) as SteveCredentials
      credentials[cred.env] = { clientId: value.clientId, clientSecret: value.clientSecret, shopCode: value.shopCode }
    } catch {
      // Unreadable: treated as missing (see above).
    }
  }
  return {
    tenantId,
    credentials,
    settings: row.orders_override === null ? {} : { ordersOverride: row.orders_override },
  }
}

/** Store (or replace) one environment's credentials, encrypted. */
export async function saveCredentials(
  db: D1Database,
  keyring: Keyring,
  tenantId: string,
  env: SteveEnv,
  credentials: SteveCredentials,
  now: number = Date.now(),
): Promise<void> {
  const ciphertext = await encryptJson(
    await keyring.credentialKey(tenantId),
    { clientId: credentials.clientId, clientSecret: credentials.clientSecret, shopCode: credentials.shopCode },
    credentialAad(tenantId, env),
  )
  await db.batch([
    db
      .prepare(
        `INSERT INTO tenant_credentials (tenant_id, env, ciphertext, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (tenant_id, env) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`,
      )
      .bind(tenantId, env, ciphertext, now),
    // The cached order count may belong to the previous shop.
    db.prepare('DELETE FROM order_count_cache WHERE tenant_id = ?1 AND env = ?2').bind(tenantId, env),
  ])
}

/** Set (a whole number) or clear (null) the manual 14-day order count. */
export async function setOrdersOverride(db: D1Database, tenantId: string, value: number | null): Promise<void> {
  await db.prepare('UPDATE tenants SET orders_override = ?2 WHERE id = ?1').bind(tenantId, value).run()
}

/** Every user of a tenant. */
export async function listTenantUsers(db: D1Database, tenantId: string): Promise<User[]> {
  const { results } = await db
    .prepare('SELECT id, email, tenant_id FROM users WHERE tenant_id = ?1')
    .bind(tenantId)
    .all<UserRow>()
  return results.map((row) => toUser(row) as User)
}

/**
 * Delete a tenant and everything stored for it in D1, in one transaction.
 * Revoke OAuth grants first (see the settings page): once the users are gone
 * they cannot sign in to retry. Returns the users that were deleted.
 */
export async function deleteTenantData(db: D1Database, tenantId: string): Promise<User[]> {
  const users = await listTenantUsers(db, tenantId)
  const byTenant = (table: string) => db.prepare(`DELETE FROM ${table} WHERE tenant_id = ?1`).bind(tenantId)
  await db.batch([
    ...users.map((u) => db.prepare('DELETE FROM magic_link_tokens WHERE email = ?1').bind(u.email)),
    byTenant('api_keys'),
    byTenant('tenant_credentials'),
    byTenant('budget_counts'),
    byTenant('order_count_cache'),
    byTenant('preview_tokens'),
    byTenant('audit_log'),
    byTenant('users'),
    db.prepare('DELETE FROM tenants WHERE id = ?1').bind(tenantId),
  ])
  return users
}
