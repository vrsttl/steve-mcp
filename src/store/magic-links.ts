/**
 * Sign-in links. The emailed token is random (32 bytes) and stored only as a
 * SHA-256 hash, works once, for 15 minutes, and only in the browser that asked
 * for it: the row keeps the hash of a nonce that browser holds in a signed
 * cookie. Opening the link (GET) never uses it up; only the POST does.
 * The row also keeps a keyed hash of the requesting IP, for the per address
 * and IP limit (never the IP itself).
 */

import { randomToken, sha256Hex } from '../crypto.js'

export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000
/** Links one email may get from one IP within MAGIC_LINK_TTL_MS. */
export const MAGIC_LINK_MAX_PER_EMAIL_AND_IP = 3
/** Window of the per-email cap, across all IPs. */
export const MAGIC_LINK_EMAIL_WINDOW_MS = 60 * 60 * 1000
/** Links one email may get within MAGIC_LINK_EMAIL_WINDOW_MS, from any IP. */
export const MAGIC_LINK_MAX_PER_EMAIL = 10
/** Used or expired rows are deleted after this long. */
const RETENTION_MS = 24 * 60 * 60 * 1000

export type MagicLinkPurpose = 'oauth' | 'settings'

export interface MagicLink {
  tokenHash: string
  email: string
  purpose: MagicLinkPurpose
  nonceHash: string
  /** The approved OAuth request (JSON) for purpose oauth. */
  authRequest?: string
  expiresAt: number
  usedAt?: number
}

interface Row {
  token_hash: string
  email: string
  purpose: MagicLinkPurpose
  nonce_hash: string
  auth_request: string | null
  expires_at: number
  used_at: number | null
}

export interface NewMagicLink {
  email: string
  purpose: MagicLinkPurpose
  nonceHash: string
  /** Keyring.hashIp of the requesting client. */
  ipHash: string
  authRequest?: string
}

/** Links in a window and when the oldest of them was created (null when none). */
export interface LinkWindow {
  count: number
  oldest: number | null
}

/**
 * Create a link unless one of the address limits is reached; returns the token
 * for the email (never stored), or undefined when refused. Both windows are
 * counted inside the insert itself, so parallel requests cannot pass together.
 */
export async function createMagicLink(db: D1Database, link: NewMagicLink, now: number = Date.now()): Promise<string | undefined> {
  const token = randomToken()
  const [, inserted] = await db.batch([
    db.prepare('DELETE FROM magic_link_tokens WHERE expires_at < ?1').bind(now - RETENTION_MS),
    db
      .prepare(
        `INSERT INTO magic_link_tokens (token_hash, email, purpose, nonce_hash, ip_hash, auth_request, created_at, expires_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
         WHERE (SELECT COUNT(*) FROM magic_link_tokens WHERE email = ?2 AND ip_hash = ?5 AND created_at > ?9) < ?10
           AND (SELECT COUNT(*) FROM magic_link_tokens WHERE email = ?2 AND created_at > ?11) < ?12`,
      )
      .bind(
        await sha256Hex(token),
        link.email,
        link.purpose,
        link.nonceHash,
        link.ipHash,
        link.authRequest ?? null,
        now,
        now + MAGIC_LINK_TTL_MS,
        now - MAGIC_LINK_TTL_MS,
        MAGIC_LINK_MAX_PER_EMAIL_AND_IP,
        now - MAGIC_LINK_EMAIL_WINDOW_MS,
        MAGIC_LINK_MAX_PER_EMAIL,
      ),
  ])
  return inserted.meta.changes === 1 ? token : undefined
}

/** Remove a link whose email was never sent, so it neither works nor counts toward the limit. */
export async function deleteMagicLink(db: D1Database, token: string): Promise<void> {
  await db.prepare('DELETE FROM magic_link_tokens WHERE token_hash = ?1').bind(await sha256Hex(token)).run()
}

/** Links sent to this email from this IP (hash) in the last MAGIC_LINK_TTL_MS. */
export async function linksForEmailAndIp(db: D1Database, email: string, ipHash: string, now: number = Date.now()): Promise<LinkWindow> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM magic_link_tokens WHERE email = ?1 AND ip_hash = ?2 AND created_at > ?3')
    .bind(email, ipHash, now - MAGIC_LINK_TTL_MS)
    .first<LinkWindow>()
  return row as LinkWindow
}

/** Links sent to this email from any IP in the last MAGIC_LINK_EMAIL_WINDOW_MS. */
export async function linksForEmail(db: D1Database, email: string, now: number = Date.now()): Promise<LinkWindow> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count, MIN(created_at) AS oldest FROM magic_link_tokens WHERE email = ?1 AND created_at > ?2')
    .bind(email, now - MAGIC_LINK_EMAIL_WINDOW_MS)
    .first<LinkWindow>()
  return row as LinkWindow
}

/** Look a link up by its token, in whatever state it is. */
export async function findMagicLink(db: D1Database, token: string): Promise<MagicLink | undefined> {
  const row = await db
    .prepare(
      'SELECT token_hash, email, purpose, nonce_hash, auth_request, expires_at, used_at FROM magic_link_tokens WHERE token_hash = ?1',
    )
    .bind(await sha256Hex(token))
    .first<Row>()
  if (!row) return undefined
  const link: MagicLink = {
    tokenHash: row.token_hash,
    email: row.email,
    purpose: row.purpose,
    nonceHash: row.nonce_hash,
    expiresAt: row.expires_at,
  }
  if (row.auth_request !== null) link.authRequest = row.auth_request
  if (row.used_at !== null) link.usedAt = row.used_at
  return link
}

/** Use a link up. True only for the one request that does, while it is still valid. */
export async function consumeMagicLink(db: D1Database, tokenHash: string, now: number = Date.now()): Promise<boolean> {
  const result = await db
    .prepare('UPDATE magic_link_tokens SET used_at = ?2 WHERE token_hash = ?1 AND used_at IS NULL AND expires_at > ?2')
    .bind(tokenHash, now)
    .run()
  return result.meta.changes === 1
}
