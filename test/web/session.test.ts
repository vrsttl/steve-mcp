import { describe, expect, it } from 'vitest'

import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  SIGNIN_COOKIE,
  checkCsrf,
  clearCookie,
  csrfToken,
  issueSession,
  parseCookies,
  readSession,
  readSigninNonce,
  setCookie,
  signinNonce,
} from '../../src/web/session.js'
import { OTHER_MASTER_KEY, testKeyring } from '../helpers/keys.js'
import { createKeyring } from '../../src/crypto.js'

const NOW = 1_800_000_000_000

function withCookie(cookie: string): Request {
  return new Request('https://x.example/', { headers: { Cookie: cookie } })
}

/** "name=value" from a Set-Cookie string. */
function pair(setCookieValue: string): string {
  return setCookieValue.split(';')[0]
}

describe('cookies', () => {
  it('parses a Cookie header and skips junk', () => {
    expect([...parseCookies('a=1; b = 2 ;junk; =x; c=x=y')]).toEqual([
      ['a', '1'],
      ['b', '2'],
      ['c', 'x=y'],
    ])
    expect(parseCookies(null).size).toBe(0)
  })

  it('sets host-only, secure, httpOnly, lax cookies and clears them', () => {
    expect(setCookie('n', 'v', 90_500)).toBe('n=v; Max-Age=90; Path=/; Secure; HttpOnly; SameSite=Lax')
    expect(clearCookie('n')).toContain('Max-Age=0')
  })
})

describe('session cookie', () => {
  it('round-trips and expires', async () => {
    const keyring = await testKeyring()
    const cookie = await issueSession(keyring, 'usr_1', NOW)
    expect(cookie.startsWith(`${SESSION_COOKIE}=`)).toBe(true)
    const session = await readSession(keyring, withCookie(pair(cookie)), NOW)
    expect(session?.userId).toBe('usr_1')
    expect(await readSession(keyring, withCookie(pair(cookie)), NOW + SESSION_TTL_MS)).toBeUndefined()
  })

  it('rejects tampered, foreign, malformed or missing cookies', async () => {
    const keyring = await testKeyring()
    const other = await createKeyring(OTHER_MASTER_KEY)
    const value = pair(await issueSession(keyring, 'usr_1', NOW)).split('=')[1]
    const [, expires, signature] = value.split('.')
    for (const bad of [
      `usr_2.${expires}.${signature}`,
      `${value}.extra`,
      `usr_1.${expires}.`,
      `usr_1.${expires}`,
    ]) {
      expect(await readSession(keyring, withCookie(`${SESSION_COOKIE}=${bad}`), NOW)).toBeUndefined()
    }
    expect(await readSession(other, withCookie(`${SESSION_COOKIE}=${value}`), NOW)).toBeUndefined()
    expect(await readSession(keyring, new Request('https://x.example/'), NOW)).toBeUndefined()
  })
})

describe('sign-in nonce', () => {
  it('creates a nonce, then keeps the one the browser holds', async () => {
    const keyring = await testKeyring()
    const first = await signinNonce(keyring, new Request('https://x.example/'))
    expect(first.cookie.startsWith(`${SIGNIN_COOKIE}=`)).toBe(true)
    const again = await signinNonce(keyring, withCookie(pair(first.cookie)))
    expect(again.nonce).toBe(first.nonce)
    expect(await readSigninNonce(keyring, withCookie(pair(first.cookie)))).toBe(first.nonce)
  })

  it('ignores a forged or malformed nonce cookie', async () => {
    const keyring = await testKeyring()
    for (const bad of ['abc.def', 'abc', 'a.b.c', 'abc.']) {
      expect(await readSigninNonce(keyring, withCookie(`${SIGNIN_COOKIE}=${bad}`))).toBeUndefined()
    }
    expect(await readSigninNonce(keyring, new Request('https://x.example/'))).toBeUndefined()
  })
})

describe('CSRF', () => {
  it('accepts only the token derived from this session', async () => {
    const keyring = await testKeyring()
    const session = { userId: 'usr_1', value: 'usr_1.1.sig' }
    const token = await csrfToken(keyring, session)
    expect(await checkCsrf(keyring, session, token)).toBe(true)
    expect(await checkCsrf(keyring, { ...session, value: 'usr_1.2.sig' }, token)).toBe(false)
    expect(await checkCsrf(keyring, session, '')).toBe(false)
    expect(await checkCsrf(keyring, session, null)).toBe(false)
  })
})
