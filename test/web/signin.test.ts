import { describe, expect, it } from 'vitest'

import { MAGIC_LINK_TTL_MS } from '../../src/store/magic-links.js'
import { SESSION_COOKIE } from '../../src/web/session.js'
import { useMsw } from '../helpers/steve.js'
import {
  authorizePath,
  createHarness,
  handleFrom,
  mailbox,
  pkce,
  registerClient,
  type Browser,
  type Harness,
} from '../helpers/worker.js'

useMsw()

/** Ask for a settings sign-in link in this browser; returns the emailed token. */
async function requestLink(h: Harness, browser: Browser, email = 'ops@example.com'): Promise<string> {
  const res = await browser.fetch('/login', { form: { email } })
  expect(res.status).toBe(200)
  return h.mails[h.mails.length - 1].token
}

function linkRow(h: Harness): Record<string, unknown> {
  return h.d1.rows('magic_link_tokens')[0]
}

describe('sign-in link request', () => {
  it('emails a single-use link, stores only its hash and sets the nonce cookie', async () => {
    const h = createHarness()
    const browser = h.browser()
    const res = await browser.fetch('/login', { form: { email: ' Ops@Example.com ' } })
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('ops@example.com')
    expect(html).toContain('this computer and in this browser')
    expect(h.mails).toHaveLength(1)
    const [mail] = h.mails
    expect(mail.to).toBe('ops@example.com')
    expect(mail.link.startsWith('https://steve-mcp.pizzamania.store/auth/magic?token=')).toBe(true)
    const row = linkRow(h)
    expect(row.token_hash).not.toBe(mail.token)
    expect(JSON.stringify(row)).not.toContain(mail.token)
    expect(row.purpose).toBe('settings')
    expect(browser.cookies.has('__Host-smcp-signin')).toBe(true)
  })

  it('rate-limits links per address', async () => {
    const h = createHarness()
    const browser = h.browser()
    for (let i = 0; i < 3; i++) await requestLink(h, browser)
    const res = await browser.fetch('/login', { form: { email: 'ops@example.com' } })
    expect(res.status).toBe(429)
    expect(h.mails).toHaveLength(3)
  })

  it('reports a mail failure without setting the nonce cookie', async () => {
    const h = createHarness()
    mailbox(500)
    const browser = h.browser()
    const res = await browser.fetch('/login', { form: { email: 'ops@example.com' } })
    expect(res.status).toBe(502)
    expect(browser.cookies.has('__Host-smcp-signin')).toBe(false)
  })

  it('drops the link of an unsent email so it neither works nor counts toward the limit', async () => {
    const h = createHarness()
    mailbox(500)
    const browser = h.browser()
    for (let i = 0; i < 3; i++) {
      expect((await browser.fetch('/login', { form: { email: 'ops@example.com' } })).status).toBe(502)
    }
    expect(h.d1.rows('magic_link_tokens')).toHaveLength(0)
    mailbox()
    expect((await browser.fetch('/login', { form: { email: 'ops@example.com' } })).status).toBe(200)
  })
})

describe('sign-in link request from an app', () => {
  async function approveWithEmail(h: Harness, browser: Browser): Promise<Response> {
    const clientId = await registerClient(h)
    const { challenge } = await pkce()
    const path = authorizePath(clientId, challenge)
    const handle = handleFrom(await (await browser.fetch(path)).text())
    return browser.fetch(path, { form: { handle, decision: 'approve', email: 'ops@example.com' } })
  }

  it('tells the user to start again from the app when the email cannot be sent', async () => {
    const h = createHarness()
    mailbox(500)
    const res = await approveWithEmail(h, h.browser())
    expect(res.status).toBe(502)
    expect(await res.text()).toContain('Start connecting again from your app.')
  })

  it('tells the user to start again from the app when rate-limited', async () => {
    const h = createHarness()
    const browser = h.browser()
    for (let i = 0; i < 3; i++) await requestLink(h, browser)
    const res = await approveWithEmail(h, browser)
    expect(res.status).toBe(429)
    expect(await res.text()).toContain('Start connecting again from your app.')
  })

  it('keeps the settings wording without the app hint', async () => {
    const h = createHarness()
    mailbox(500)
    const res = await h.browser().fetch('/login', { form: { email: 'ops@example.com' } })
    expect(await res.text()).not.toContain('from your app')
  })
})

describe('GET /auth/magic', () => {
  it('shows only a Sign in button and uses nothing up (mail scanners)', async () => {
    const h = createHarness()
    const browser = h.browser()
    const token = await requestLink(h, browser)
    const res = await browser.fetch(`/auth/magic?token=${token}`)
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('<button class="primary" type="submit">Sign in</button>')
    expect(html).toContain('same computer and in the same browser')
    expect(linkRow(h).used_at).toBeNull()
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(false)
    // Opening it again still works.
    expect((await browser.fetch(`/auth/magic?token=${token}`)).status).toBe(200)
  })

  it('rejects a missing or unknown token', async () => {
    const h = createHarness()
    const browser = h.browser()
    expect((await browser.fetch('/auth/magic')).status).toBe(400)
    expect((await browser.fetch('/auth/magic?token=nope')).status).toBe(400)
  })

  it('tells another device to open the link where sign-in started', async () => {
    const h = createHarness()
    const token = await requestLink(h, h.browser())
    const res = await h.browser().fetch(`/auth/magic?token=${token}`)
    expect(res.status).toBe(409)
    expect(await res.text()).toContain('Open this link on the device where you started')
  })

  it('answers 405 to other methods', async () => {
    const h = createHarness()
    const res = await h.browser().fetch('/auth/magic', { method: 'PUT' })
    expect(res.status).toBe(405)
    expect(res.headers.get('Allow')).toBe('GET, POST')
  })
})

describe('POST /auth/magic', () => {
  it('uses the link up, signs in and opens the settings', async () => {
    const h = createHarness()
    const browser = h.browser()
    const token = await requestLink(h, browser)
    const res = await browser.fetch('/auth/magic', { form: { token } })
    expect(res.status).toBe(303)
    expect(res.headers.get('Location')).toBe('/settings')
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(true)
    expect(linkRow(h).used_at).not.toBeNull()
    expect(h.d1.rows('users')).toMatchObject([{ email: 'ops@example.com', role: 'owner' }])
    expect(h.d1.rows('tenants')).toHaveLength(1)
    const settings = await browser.fetch('/settings')
    expect(await settings.text()).toContain('Signed in as <strong>ops@example.com</strong>')
  })

  it('refuses a form without a token', async () => {
    const h = createHarness()
    expect((await h.browser().fetch('/auth/magic', { form: {} })).status).toBe(400)
  })

  it('refuses a replay', async () => {
    const h = createHarness()
    const browser = h.browser()
    const token = await requestLink(h, browser)
    await browser.fetch('/auth/magic', { form: { token } })
    const replay = await browser.fetch('/auth/magic', { form: { token } })
    expect(replay.status).toBe(410)
    expect(await replay.text()).toContain('already used')
    expect((await browser.fetch(`/auth/magic?token=${token}`)).status).toBe(410)
  })

  it('refuses an expired link', async () => {
    const h = createHarness()
    const browser = h.browser()
    const token = await requestLink(h, browser)
    h.d1.db.prepare('UPDATE magic_link_tokens SET expires_at = ?').run(Date.now() - 1)
    const res = await browser.fetch('/auth/magic', { form: { token } })
    expect(res.status).toBe(410)
    expect(await res.text()).toContain('expired')
    expect(MAGIC_LINK_TTL_MS).toBe(15 * 60 * 1000)
  })

  it('refuses a mismatched nonce cookie without using the link up', async () => {
    const h = createHarness()
    const token = await requestLink(h, h.browser())
    const other = h.browser()
    await requestLink(h, other, 'someone@example.com')
    const res = await other.fetch('/auth/magic', { form: { token } })
    expect(res.status).toBe(409)
    expect(linkRow(h).used_at).toBeNull()
    expect(other.cookies.has(SESSION_COOKIE)).toBe(false)
  })

  it('signs in only one of two overlapping redemptions', async () => {
    const h = createHarness()
    const browser = h.browser()
    const token = await requestLink(h, browser)
    const responses = await Promise.all([
      browser.fetch('/auth/magic', { form: { token } }),
      browser.fetch('/auth/magic', { form: { token } }),
    ])
    expect(responses.map((r) => r.status).sort()).toEqual([303, 410])
    expect(h.d1.rows('users')).toHaveLength(1)
  })

  it('refuses a link used up between the check and the update', async () => {
    const h = createHarness()
    const browser = h.browser()
    const token = await requestLink(h, browser)
    const original = h.d1.prepare.bind(h.d1)
    h.d1.prepare = ((sql: string) =>
      sql.startsWith('UPDATE magic_link_tokens') ? original(`${sql} AND 0`) : original(sql)) as typeof h.d1.prepare
    const res = await browser.fetch('/auth/magic', { form: { token } })
    expect(res.status).toBe(410)
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(false)
  })

  it('reports an app connection that can no longer finish', async () => {
    const h = createHarness()
    const browser = h.browser()
    const clientId = await registerClient(h)
    const { challenge } = await pkce()
    const path = authorizePath(clientId, challenge)
    const handle = handleFrom(await (await browser.fetch(path)).text())
    await browser.fetch(path, { form: { handle, decision: 'approve', email: 'ops@example.com' } })
    const stored = JSON.parse(linkRow(h).auth_request as string)
    h.d1.db.prepare('UPDATE magic_link_tokens SET auth_request = ?').run(JSON.stringify({ ...stored, clientId: 'gone' }))
    const res = await browser.fetch('/auth/magic', { form: { token: h.mails[0].token } })
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('Could not finish connecting your app')
    // Signed in anyway.
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(true)
  })
})
