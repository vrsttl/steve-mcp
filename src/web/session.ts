/**
 * Cookies for the browser pages: a signed session after sign-in, and a
 * signed sign-in nonce that ties an emailed link to the browser that asked
 * for it. Both are `__Host-`, Secure, HttpOnly and SameSite=Lax, signed with
 * an HMAC key derived from MASTER_KEY, and carry no secrets of their own.
 */

import { randomToken, type Keyring } from '../crypto.js'
import { MAGIC_LINK_TTL_MS } from '../store/magic-links.js'

export const SESSION_COOKIE = '__Host-smcp-session'
export const SIGNIN_COOKIE = '__Host-smcp-signin'
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000

export function parseCookies(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>()
  for (const raw of (header ?? '').split(';')) {
    const part = raw.trim()
    const eq = part.indexOf('=')
    if (eq > 0) cookies.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim())
  }
  return cookies
}

export function setCookie(name: string, value: string, maxAgeMs: number): string {
  return `${name}=${value}; Max-Age=${Math.floor(maxAgeMs / 1000)}; Path=/; Secure; HttpOnly; SameSite=Lax`
}

export function clearCookie(name: string): string {
  return setCookie(name, '', 0)
}

export interface Session {
  userId: string
  /** The raw cookie value; CSRF tokens are derived from it. */
  value: string
}

export async function issueSession(keyring: Keyring, userId: string, now: number): Promise<string> {
  const payload = `${userId}.${now + SESSION_TTL_MS}`
  return setCookie(SESSION_COOKIE, `${payload}.${await keyring.sign(`session:${payload}`)}`, SESSION_TTL_MS)
}

export async function readSession(keyring: Keyring, request: Request, now: number): Promise<Session | undefined> {
  const value = parseCookies(request.headers.get('Cookie')).get(SESSION_COOKIE)
  const [userId, expires, signature, ...rest] = (value ?? '').split('.')
  if (value === undefined || rest.length > 0 || !signature) return undefined
  if (!(Number(expires) > now)) return undefined
  return (await keyring.verify(`session:${userId}.${expires}`, signature)) ? { userId, value } : undefined
}

/**
 * The browser's sign-in nonce: the one it already holds (so every link it
 * asked for keeps working) or a new one. Returns it with a Set-Cookie value
 * that (re)starts its 15 minutes.
 */
export async function signinNonce(keyring: Keyring, request: Request): Promise<{ nonce: string; cookie: string }> {
  const nonce = (await readSigninNonce(keyring, request)) ?? randomToken()
  const cookie = setCookie(SIGNIN_COOKIE, `${nonce}.${await keyring.sign(`signin:${nonce}`)}`, MAGIC_LINK_TTL_MS)
  return { nonce, cookie }
}

export async function readSigninNonce(keyring: Keyring, request: Request): Promise<string | undefined> {
  const value = parseCookies(request.headers.get('Cookie')).get(SIGNIN_COOKIE)
  const [nonce, signature, ...rest] = (value ?? '').split('.')
  if (value === undefined || rest.length > 0 || !signature) return undefined
  return (await keyring.verify(`signin:${nonce}`, signature)) ? nonce : undefined
}

export function csrfToken(keyring: Keyring, session: Session): Promise<string> {
  return keyring.sign(`csrf:${session.value}`)
}

export function checkCsrf(keyring: Keyring, session: Session, presented: unknown): Promise<boolean> {
  return typeof presented === 'string' && presented.length > 0
    ? keyring.verify(`csrf:${session.value}`, presented)
    : Promise.resolve(false)
}
