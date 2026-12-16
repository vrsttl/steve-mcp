import { getOAuthApi } from '@cloudflare/workers-oauth-provider'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import { providerOptions } from '../../src/index.js'
import { tenantTokenPrefix } from '../../src/kv-token-store.js'
import { SESSION_COOKIE } from '../../src/web/session.js'
import { BASE as STEVE, TOKEN_URL, json, server, useMsw } from '../helpers/steve.js'
import { BASE, connectApp, createHarness, csrfFrom, type Browser, type Harness } from '../helpers/worker.js'

useMsw()

const CREDS = { env: 'sandbox', clientId: 'client-1234567', clientSecret: 'secret-xyz', shopCode: 'SHOP1' }

async function signIn(h: Harness, email = 'ops@example.com'): Promise<{ browser: Browser; csrf: string; tenantId: string }> {
  const browser = h.browser()
  await browser.fetch('/login', { form: { email } })
  await browser.fetch('/auth/magic', { form: { token: h.mails[h.mails.length - 1].token } })
  const csrf = csrfFrom(await (await browser.fetch('/settings')).text())
  const user = (h.d1.rows('users') as Array<{ email: string; tenant_id: string }>).find((u) => u.email === email)!
  return { browser, csrf, tenantId: user.tenant_id }
}

/** Steve answers the credential check: token status, then the shops it returns. */
function steveCheck(tokenStatus = 200, shops: Array<{ shopCode: string }> = [{ shopCode: 'SHOP1' }], shopStatus = 200): URL[] {
  const urls: URL[] = []
  server.use(
    http.post(TOKEN_URL.sandbox, () =>
      tokenStatus === 200
        ? HttpResponse.json({ access_token: 'tok', token_type: 'Bearer', expires_in: 3600 })
        : HttpResponse.json({ error: 'invalid_client' }, { status: tokenStatus }),
    ),
    http.get(`${STEVE.sandbox}/shop`, ({ request }) => {
      urls.push(new URL(request.url))
      return shopStatus === 200 ? json({ data: shops }) : json({ message: 'down' }, shopStatus)
    }),
  )
  return urls
}

describe('settings sign-in', () => {
  it('shows the sign-in form without a session', async () => {
    const h = createHarness()
    const res = await h.browser().fetch('/settings')
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('action="/login"')
    expect(html).not.toContain('<h2>Steve credentials')
  })

  it('rejects an invalid email on /login', async () => {
    const h = createHarness()
    const res = await h.browser().fetch('/login', { form: { email: 'nope' } })
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('Enter a valid email address.')
  })

  it('signs out', async () => {
    const h = createHarness()
    const { browser } = await signIn(h)
    const res = await browser.fetch('/logout', { form: {} })
    expect(res.status).toBe(200)
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(false)
    expect(await (await browser.fetch('/settings')).text()).toContain('action="/login"')
  })

  it('treats a session whose user is gone as signed out', async () => {
    const h = createHarness()
    const { browser } = await signIn(h)
    h.d1.db.prepare('DELETE FROM users').run()
    expect(await (await browser.fetch('/settings')).text()).toContain('action="/login"')
  })

  it('signs out a session whose tenant is gone while its user row remains', async () => {
    const h = createHarness()
    const { browser, csrf, tenantId } = await signIn(h)
    h.d1.db.exec('PRAGMA foreign_keys = OFF')
    h.d1.db.prepare('DELETE FROM tenants WHERE id = ?').run(tenantId)
    h.d1.db.exec('PRAGMA foreign_keys = ON')
    const action = await browser.fetch('/settings/orders', { form: { orders: '5', csrf } })
    expect(action.status).toBe(401)
    expect(await action.text()).toContain('action="/login"')
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(false)
  })

  it('answers 404 for GET on POST-only paths and for unknown paths', async () => {
    const h = createHarness()
    const browser = h.browser()
    for (const path of ['/login', '/logout', '/settings/orders', '/settings/nope', '/nope']) {
      const res = await browser.fetch(path)
      expect(res.status).toBe(404)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_found')
    }
  })

  it('refuses actions without a session or with a bad CSRF token', async () => {
    const h = createHarness()
    const anonymous = await h.browser().fetch('/settings/orders', { form: { orders: '5' } })
    expect(anonymous.status).toBe(401)
    const { browser } = await signIn(h)
    const forged = await browser.fetch('/settings/orders', { form: { orders: '5', csrf: 'forged' } })
    expect(forged.status).toBe(403)
    const missing = await browser.fetch('/settings/orders', { form: { orders: '5' } })
    expect(missing.status).toBe(403)
  })
})

describe('Steve credentials', () => {
  it('checks them with Steve, then stores them encrypted and drops cached tokens', async () => {
    const h = createHarness()
    const { browser, csrf, tenantId } = await signIn(h)
    await h.tokenCache.put(`${tenantTokenPrefix(tenantId)}old`, 'stale')
    const urls = steveCheck()
    const res = await browser.fetch('/settings/credentials', { form: { ...CREDS, csrf } })
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('Checked with Steve and saved.')
    expect(html).toContain('shop <strong>SHOP1</strong>, client id ********4567')
    expect(html).toContain('Check and replace')
    expect(urls[0].searchParams.get('filter[shopCode]')).toBe('SHOP1')
    const [row] = h.d1.rows('tenant_credentials')
    expect(row).toMatchObject({ tenant_id: tenantId, env: 'sandbox' })
    expect(String(row.ciphertext)).not.toContain('secret-xyz')
    expect(String(row.ciphertext)).not.toContain('client-1234567')
    expect([...h.tokenCache.data.keys()]).toEqual([])
    // The check counts against the budget, and the budget row shows up.
    expect(h.d1.rows('budget_counts').length).toBeGreaterThan(0)
    expect(html).toMatch(/<tr><td>Sandbox \(test\)<\/td><td>2<\/td><td>10,000<\/td><td>not counted yet/)
  })

  it('saves checked credentials when counting the check or clearing old tokens fails, and logs the error kind only', async () => {
    const h = createHarness()
    const { browser, csrf } = await signIn(h)
    steveCheck()
    const prepare = h.d1.prepare.bind(h.d1)
    vi.spyOn(h.d1, 'prepare').mockImplementation((sql: string) => {
      if (sql.startsWith('INSERT INTO budget_counts')) throw new Error('D1_ERROR: simulated outage')
      return prepare(sql)
    })
    vi.spyOn(h.tokenCache, 'list').mockRejectedValue(new Error('KV down'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let res: Response
    try {
      res = await browser.fetch('/settings/credentials', { form: { ...CREDS, csrf } })
      expect(warn.mock.calls.map((call) => JSON.parse(String(call[0])))).toEqual([
        { level: 'warn', event: 'budget.record_failed', errorKind: 'Error' },
        { level: 'warn', event: 'token_cache.clear_failed', errorKind: 'Error' },
      ])
    } finally {
      warn.mockRestore()
    }
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('Checked with Steve and saved.')
    expect(h.d1.rows('tenant_credentials')).toHaveLength(1)
  })

  it('does not store credentials Steve rejects', async () => {
    const h = createHarness()
    const { browser, csrf } = await signIn(h)
    steveCheck(401)
    const res = await browser.fetch('/settings/credentials', { form: { ...CREDS, csrf } })
    expect(res.status).toBe(400)
    const html = await res.text()
    expect(html).toContain('Not saved. Steve did not accept this client id and secret for sandbox (test).')
    expect(html).not.toContain('secret-xyz')
    expect(h.d1.rows('tenant_credentials')).toEqual([])
  })

  it('does not store credentials that do not reach the shop code', async () => {
    const h = createHarness()
    const { browser, csrf } = await signIn(h)
    steveCheck(200, [{ shopCode: 'OTHER' }])
    const res = await browser.fetch('/settings/credentials', { form: { ...CREDS, csrf } })
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('do not give access to the shop code &#34;SHOP1&#34;')
    expect(h.d1.rows('tenant_credentials')).toEqual([])
  })

  it('does not store credentials when Steve fails or answers without data', async () => {
    const h = createHarness()
    const { browser, csrf } = await signIn(h)
    steveCheck(200, [], 503)
    const down = await browser.fetch('/settings/credentials', { form: { ...CREDS, csrf } })
    expect(down.status).toBe(400)
    expect(await down.text()).toContain('Not saved.')
    server.use(http.get(`${STEVE.sandbox}/shop`, () => json({})))
    const empty = await browser.fetch('/settings/credentials', { form: { ...CREDS, csrf } })
    expect(empty.status).toBe(400)
    expect(h.d1.rows('tenant_credentials')).toEqual([])
  })

  it('requires every field and a known environment', async () => {
    const h = createHarness()
    const { browser, csrf } = await signIn(h)
    for (const form of [
      { ...CREDS, clientSecret: '  ' },
      { ...CREDS, env: 'staging' },
      { ...CREDS, shopCode: 'x'.repeat(201) },
    ]) {
      const res = await browser.fetch('/settings/credentials', { form: { ...form, csrf } })
      expect(res.status).toBe(400)
    }
    const { clientId: _omit, ...missing } = CREDS
    expect((await browser.fetch('/settings/credentials', { form: { ...missing, csrf } })).status).toBe(400)
  })

  it('masks a short client id completely', async () => {
    const h = createHarness()
    const { browser, csrf } = await signIn(h)
    steveCheck()
    const html = await (await browser.fetch('/settings/credentials', { form: { ...CREDS, clientId: 'abc', csrf } })).text()
    expect(html).toContain('client id ****.')
  })
})

describe('order count override', () => {
  it('sets, shows and clears the override', async () => {
    const h = createHarness()
    const { browser, csrf, tenantId } = await signIn(h)
    steveCheck()
    await browser.fetch('/settings/credentials', { form: { ...CREDS, csrf } })
    const set = await browser.fetch('/settings/orders', { form: { orders: ' 120 ', csrf } })
    const html = await set.text()
    expect(html).toContain('Order count saved.')
    expect(html).toContain('value="120"')
    expect(html).toContain('<td>22,000</td><td>120 (set by you)</td>')
    const cleared = await (await browser.fetch('/settings/orders', { form: { orders: '', csrf } })).text()
    expect(cleared).toContain("Using Steve's order count.")
    const countedAt = Date.now()
    h.d1.db
      .prepare("INSERT INTO order_count_cache (tenant_id, env, day, status, attempted_at, count, counted_at) VALUES (?, 'sandbox', ?, 'ok', ?, 7, ?)")
      .run(tenantId, new Date(countedAt).toISOString().slice(0, 10), countedAt, countedAt)
    const counted = await (await browser.fetch('/settings')).text()
    // The page shows the day of counted_at, so one fixed value keeps this safe across midnight.
    expect(counted).toContain(`7 (counted by Steve on ${new Date(countedAt).toISOString().slice(0, 10)})`)
  })

  it('rejects a value that is not a whole number in range', async () => {
    const h = createHarness()
    const { browser, csrf } = await signIn(h)
    for (const orders of ['-1', '2.5', 'many', '1000001']) {
      expect((await browser.fetch('/settings/orders', { form: { orders, csrf } })).status).toBe(400)
    }
    expect((await browser.fetch('/settings/orders', { form: { csrf } })).status).toBe(200)
  })
})

describe('API keys', () => {
  it('shows a new key once, stores only its hash and revokes it', async () => {
    const h = createHarness()
    const { browser, csrf } = await signIn(h)
    const created = await (await browser.fetch('/settings/api-keys', { form: { name: 'reports', csrf } })).text()
    const key = /<code>(smcp_[^<]+)<\/code>/.exec(created)![1]
    expect(created).toContain('it is not shown again')
    expect(JSON.stringify(h.d1.rows('api_keys'))).not.toContain(key)
    const listed = await (await browser.fetch('/settings')).text()
    expect(listed).not.toContain(key)
    expect(listed).toContain('<td>reports</td>')
    expect(listed).toContain('<td>never</td>')

    const rest = await h.fetch(
      new Request(`${BASE}/api/tools/api_budget_status`, { method: 'POST', headers: { Authorization: `Bearer ${key}` } }),
    )
    expect(rest.status).toBe(403)
    expect(((await rest.json()) as { error: { code: string } }).error.code).toBe('no_credentials')
    expect(await (await browser.fetch('/settings')).text()).not.toContain('<td>never</td>')

    const id = String(h.d1.rows('api_keys')[0].id)
    const revoked = await browser.fetch('/settings/api-keys/revoke', { form: { id, csrf } })
    expect(await revoked.text()).toContain('API key revoked.')
    const after = await h.fetch(
      new Request(`${BASE}/api/tools/api_budget_status`, { method: 'POST', headers: { Authorization: `Bearer ${key}` } }),
    )
    expect(after.status).toBe(401)
    expect(((await after.json()) as { error: { message: string } }).error.message).toContain('API key')
  })

  it("cannot revoke another tenant's key", async () => {
    const h = createHarness()
    const a = await signIn(h, 'a@example.com')
    await a.browser.fetch('/settings/api-keys', { form: { name: 'a', csrf: a.csrf } })
    const id = String(h.d1.rows('api_keys')[0].id)
    const b = await signIn(h, 'b@example.com')
    const res = await b.browser.fetch('/settings/api-keys/revoke', { form: { id, csrf: b.csrf } })
    expect(res.status).toBe(404)
    expect(h.d1.rows('api_keys')[0].revoked_at).toBeNull()
    expect((await b.browser.fetch('/settings/api-keys/revoke', { form: { csrf: b.csrf } })).status).toBe(404)
  })
})

describe('delete account', () => {
  it('needs the confirmation word', async () => {
    const h = createHarness()
    const { browser, csrf } = await signIn(h)
    const res = await browser.fetch('/settings/delete', { form: { confirm: 'delete', csrf } })
    expect(res.status).toBe(400)
    expect(h.d1.rows('users')).toHaveLength(1)
  })

  it('keeps the account when disconnecting apps fails, so the delete can be retried', async () => {
    const h = createHarness()
    const { browser, csrf } = await signIn(h)
    await connectApp(h, 'ops@example.com')
    const oauth = getOAuthApi(providerOptions(BASE), h.env)
    let fail = true
    // The helpers' methods live on their prototype, so wrap rather than spread.
    const flaky = Object.create(oauth) as typeof oauth
    flaky.revokeGrant = async (grantId, userId) => {
      if (fail) throw new Error('KV unavailable')
      return oauth.revokeGrant(grantId, userId)
    }
    ;(h.env as unknown as { OAUTH_PROVIDER: unknown }).OAUTH_PROVIDER = flaky
    await expect(browser.fetch('/settings/delete', { form: { confirm: 'DELETE', csrf } })).rejects.toThrow('KV unavailable')
    expect(h.d1.rows('users')).toHaveLength(1)
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(true)
    fail = false
    const retry = await browser.fetch('/settings/delete', { form: { confirm: 'DELETE', csrf } })
    expect(retry.status).toBe(200)
    expect(h.d1.rows('users')).toEqual([])
  })

  it('removes credentials, tokens, keys and grants, and disconnects every app', async () => {
    const h = createHarness()
    const { browser, csrf, tenantId } = await signIn(h)
    const first = await connectApp(h, 'ops@example.com')
    const second = await connectApp(h, 'ops@example.com')
    steveCheck()
    await browser.fetch('/settings/credentials', { form: { ...CREDS, csrf } })
    await browser.fetch('/settings/api-keys', { form: { name: 'k', csrf } })
    await h.tokenCache.put(`${tenantTokenPrefix(tenantId)}x`, 'cached')
    const userId = String(h.d1.rows('users')[0].id)
    const oauth = getOAuthApi(providerOptions(BASE), h.env)
    expect((await oauth.listUserGrants(userId)).items).toHaveLength(2)
    // Small KV pages make the grant listing page through.
    h.oauthKv.pageSize = 1

    const res = await browser.fetch('/settings/delete', { form: { confirm: 'DELETE', csrf } })
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('Account deleted')
    expect(browser.cookies.has(SESSION_COOKIE)).toBe(false)
    for (const table of ['tenants', 'users', 'tenant_credentials', 'api_keys', 'budget_counts']) {
      expect(h.d1.rows(table)).toEqual([])
    }
    expect([...h.tokenCache.data.keys()]).toEqual([])
    h.oauthKv.pageSize = 1000
    expect((await oauth.listUserGrants(userId)).items).toEqual([])
    for (const token of [first.accessToken, second.accessToken]) {
      const mcp = await h.fetch(new Request(`${BASE}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }))
      expect(mcp.status).toBe(401)
    }
  })
})

describe('credential save limit', () => {
  /** Steve accepts the credentials; counts every call to its token endpoint and GET /shop. */
  function steveCalls(): { count: number } {
    const calls = { count: 0 }
    server.use(
      http.post(TOKEN_URL.sandbox, () => {
        calls.count++
        return HttpResponse.json({ access_token: 'tok', token_type: 'Bearer', expires_in: 3600 })
      }),
      http.get(`${STEVE.sandbox}/shop`, () => {
        calls.count++
        return json({ data: [{ shopCode: 'SHOP1' }] })
      }),
    )
    return calls
  }

  it('allows 5 saves per minute per tenant and answers the 6th with 429 without calling Steve', async () => {
    const h = createHarness()
    const { browser, csrf, tenantId } = await signIn(h)
    const calls = steveCalls()
    for (let i = 0; i < 5; i++) expect((await browser.fetch('/settings/credentials', { form: { ...CREDS, csrf } })).status).toBe(200)
    const before = { calls: calls.count, budget: h.d1.rows('budget_counts') }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let res: Response
    try {
      res = await browser.fetch('/settings/credentials', { form: { ...CREDS, clientSecret: 'new-secret', csrf } })
      expect(warn.mock.calls.map((call) => JSON.parse(String(call[0])))).toEqual([
        { level: 'warn', event: 'rate_limit.exceeded', limiter: 'CREDENTIAL_SAVE_LIMITER' },
      ])
    } finally {
      warn.mockRestore()
    }
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
    expect(await res.text()).toContain('Too many attempts, try again in a minute.')
    expect(calls.count).toBe(before.calls)
    expect(h.d1.rows('budget_counts')).toEqual(before.budget)
    expect(h.limiters.credentialSave.keys).toEqual(Array(6).fill(tenantId))
    // After the period it works again.
    h.limiters.credentialSave.reset()
    expect((await browser.fetch('/settings/credentials', { form: { ...CREDS, csrf } })).status).toBe(200)
  })

  it('counts per tenant: another tenant can still save', async () => {
    const h = createHarness()
    steveCheck()
    const first = await signIn(h)
    for (let i = 0; i < 5; i++) await first.browser.fetch('/settings/credentials', { form: { ...CREDS, csrf: first.csrf } })
    expect((await first.browser.fetch('/settings/credentials', { form: { ...CREDS, csrf: first.csrf } })).status).toBe(429)
    const second = await signIn(h, 'other@example.com')
    expect((await second.browser.fetch('/settings/credentials', { form: { ...CREDS, csrf: second.csrf } })).status).toBe(200)
  })

  it('does not count an incomplete form, which never reaches Steve', async () => {
    const h = createHarness()
    const { browser, csrf } = await signIn(h)
    const res = await browser.fetch('/settings/credentials', { form: { env: 'sandbox', clientId: 'x', csrf } })
    expect(res.status).toBe(400)
    expect(h.limiters.credentialSave.keys).toEqual([])
  })
})
