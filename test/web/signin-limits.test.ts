import { describe, expect, it, vi } from 'vitest'

import { MAGIC_LINK_EMAIL_WINDOW_MS, MAGIC_LINK_TTL_MS } from '../../src/store/magic-links.js'
import { useMsw } from '../helpers/steve.js'
import { BROWSER_IP, authorizePath, createHarness, handleFrom, pkce, registerClient, type Browser, type Harness } from '../helpers/worker.js'

useMsw()

const TOO_MANY = 'Too many attempts, try again in a minute.'
const NONCE_COOKIE = '__Host-smcp-signin'

function login(browser: Browser, email: string): Promise<Response> {
  return browser.fetch('/login', { form: { email } })
}

/** Use up the per-IP allowance of this browser with 10 different addresses. */
async function exhaustIp(browser: Browser): Promise<void> {
  for (let i = 0; i < 10; i++) expect((await login(browser, `user${i}@example.com`)).status).toBe(200)
}

async function approveWithEmail(h: Harness, browser: Browser, email: string): Promise<Response> {
  const clientId = await registerClient(h)
  const { challenge } = await pkce()
  const path = authorizePath(clientId, challenge)
  const handle = handleFrom(await (await browser.fetch(path)).text())
  return browser.fetch(path, { form: { handle, decision: 'approve', email } })
}

describe('per-IP sign-in limit', () => {
  it('sends at most 10 sign-in emails per minute from one IP, whatever the address', async () => {
    const h = createHarness()
    const browser = h.browser()
    await exhaustIp(browser)
    const res = await login(browser, 'user10@example.com')
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
    expect(await res.text()).toContain(TOO_MANY)
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${NONCE_COOKIE}=`))).toBe(false)
    expect(h.mails).toHaveLength(10)
    expect(h.d1.rows('magic_link_tokens')).toHaveLength(10)
    // Another IP is not affected, and this one works again after the period.
    expect((await login(h.browser('203.0.113.9'), 'user10@example.com')).status).toBe(200)
    h.limiters.signin.reset()
    expect((await login(browser, 'user11@example.com')).status).toBe(200)
  })

  it('keys the limiter on a hash of the IP, never on the IP itself', async () => {
    const h = createHarness()
    await login(h.browser(), 'a@example.com')
    await login(h.browser('203.0.113.9'), 'a@example.com')
    const [first, second] = h.limiters.signin.keys
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(first).not.toContain(BROWSER_IP)
    expect(second).not.toBe(first)
  })

  it('puts requests without CF-Connecting-IP under one fixed key instead of skipping the limit', async () => {
    const h = createHarness()
    await exhaustIp(h.browser(null))
    expect((await login(h.browser(null), 'other@example.com')).status).toBe(429)
    // An empty header counts as missing.
    expect((await login(h.browser(''), 'other@example.com')).status).toBe(429)
    expect(new Set(h.limiters.signin.keys).size).toBe(1)
  })

  it('limits the sign-in from /authorize too, and tells the user to start again from the app', async () => {
    const h = createHarness()
    const browser = h.browser()
    await exhaustIp(browser)
    const res = await approveWithEmail(h, browser, 'ops@example.com')
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
    const html = await res.text()
    expect(html).toContain(TOO_MANY)
    expect(html).toContain('Start connecting again from your app.')
    expect(h.mails).toHaveLength(10)
  })

  it('logs a warning that names the limiter and nothing else', async () => {
    const h = createHarness()
    const browser = h.browser()
    await exhaustIp(browser)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await login(browser, 'secret-person@example.com')
      expect(warn).toHaveBeenCalledTimes(1)
      const line = String(warn.mock.calls[0][0])
      expect(JSON.parse(line)).toEqual({ level: 'warn', event: 'rate_limit.exceeded', limiter: 'SIGNIN_IP_LIMITER' })
      expect(line).not.toContain('secret-person')
      expect(line).not.toContain(BROWSER_IP)
    } finally {
      warn.mockRestore()
    }
  })
})

/** Run `fn` with console.warn captured; returns the parsed warning lines. */
async function warnings(fn: () => Promise<void>): Promise<Array<Record<string, unknown>>> {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    await fn()
    return warn.mock.calls.map((call) => JSON.parse(String(call[0])) as Record<string, unknown>)
  } finally {
    warn.mockRestore()
  }
}

describe('per-address sign-in limits', () => {
  it('keys the 3 per 15 minutes limit on address and IP, so another IP can still sign the owner in', async () => {
    const h = createHarness()
    const attacker = h.browser('203.0.113.66')
    for (let i = 0; i < 3; i++) expect((await login(attacker, 'owner@example.com')).status).toBe(200)
    let res: Response | undefined
    const logged = await warnings(async () => {
      res = await login(attacker, 'owner@example.com')
    })
    expect(res?.status).toBe(429)
    const retryAfter = Number(res?.headers.get('Retry-After'))
    expect(retryAfter).toBeGreaterThan(MAGIC_LINK_TTL_MS / 1000 - 60)
    expect(retryAfter).toBeLessThanOrEqual(MAGIC_LINK_TTL_MS / 1000)
    expect(await res?.text()).toContain('in the last 15 minutes')
    expect(logged).toEqual([{ level: 'warn', event: 'rate_limit.exceeded', limiter: 'SIGNIN_EMAIL_IP' }])
    expect(h.mails).toHaveLength(3)
    // The owner, from their own connection, is not locked out.
    expect((await login(h.browser(), 'owner@example.com')).status).toBe(200)
    expect(h.mails).toHaveLength(4)
  })

  it('caps one address at 10 links per hour, from any number of IPs', async () => {
    const h = createHarness()
    for (let i = 0; i < 10; i++) expect((await login(h.browser(`203.0.113.${i}`), 'owner@example.com')).status).toBe(200)
    let res: Response | undefined
    const logged = await warnings(async () => {
      res = await login(h.browser('198.51.100.200'), 'owner@example.com')
    })
    expect(res?.status).toBe(429)
    const retryAfter = Number(res?.headers.get('Retry-After'))
    expect(retryAfter).toBeGreaterThan(MAGIC_LINK_EMAIL_WINDOW_MS / 1000 - 60)
    expect(retryAfter).toBeLessThanOrEqual(MAGIC_LINK_EMAIL_WINDOW_MS / 1000)
    expect(await res?.text()).toContain('in the last hour')
    expect(logged).toEqual([{ level: 'warn', event: 'rate_limit.exceeded', limiter: 'SIGNIN_EMAIL' }])
    expect(h.mails).toHaveLength(10)
    expect(h.d1.rows('magic_link_tokens')).toHaveLength(10)
    // Other addresses are not affected.
    expect((await login(h.browser('198.51.100.200'), 'someone@example.com')).status).toBe(200)
  })

  it('admits at most 3 links to one address from one IP when the requests run at the same time', async () => {
    const h = createHarness()
    const browser = h.browser()
    let statuses: number[] = []
    await warnings(async () => {
      statuses = (await Promise.all(Array.from({ length: 5 }, () => login(browser, 'owner@example.com')))).map((r) => r.status)
    })
    expect(statuses.filter((s) => s === 200)).toHaveLength(3)
    expect(statuses.filter((s) => s === 429)).toHaveLength(2)
    expect(h.mails).toHaveLength(3)
    expect(h.d1.rows('magic_link_tokens')).toHaveLength(3)
  })

  it('tells the user to start again from the app when /authorize hits an address limit', async () => {
    const h = createHarness()
    const browser = h.browser()
    for (let i = 0; i < 3; i++) await login(browser, 'ops@example.com')
    const res = await approveWithEmail(h, browser, 'ops@example.com')
    expect(res.status).toBe(429)
    expect(await res.text()).toContain('Start connecting again from your app.')
  })

  it('stores only a keyed hash of the IP with the link', async () => {
    const h = createHarness()
    await login(h.browser(), 'a@example.com')
    await login(h.browser(), 'b@example.com')
    await login(h.browser('203.0.113.9'), 'c@example.com')
    const rows = h.d1.rows('magic_link_tokens')
    expect(rows[0].ip_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(rows[1].ip_hash).toBe(rows[0].ip_hash)
    expect(rows[2].ip_hash).not.toBe(rows[0].ip_hash)
    expect(JSON.stringify(rows)).not.toContain(BROWSER_IP)
    expect(JSON.stringify(rows)).not.toContain('203.0.113.9')
  })
})
