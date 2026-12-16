import { describe, expect, it, vi } from 'vitest'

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
