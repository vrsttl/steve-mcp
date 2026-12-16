import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import type { Services } from '../../src/services.js'
import { grantedScopes, handleAuthorize } from '../../src/web/authorize.js'
import { server, useMsw } from '../helpers/steve.js'
import {
  BASE,
  REDIRECT_URI,
  authorizePath,
  createHarness,
  exchangeCode,
  handleFrom,
  pkce,
  registerClient,
  type Harness,
} from '../helpers/worker.js'

useMsw()

async function start(h: Harness, options: { scope?: string; redirectUri?: string } = {}) {
  const clientId = await registerClient(h, options.redirectUri)
  const { verifier, challenge } = await pkce()
  const path = authorizePath(clientId, challenge, options)
  return { clientId, verifier, path }
}

describe('grantedScopes', () => {
  it('always includes steve:read and drops unknown scopes', () => {
    expect(grantedScopes([])).toEqual(['steve:read'])
    expect(grantedScopes(['offline_access', 'steve:read'])).toEqual(['steve:read', 'offline_access'])
    expect(grantedScopes(['steve:write', 'other'])).toEqual(['steve:read', 'steve:write'])
  })
})

describe('GET /authorize', () => {
  it('shows the app, where access goes, the scopes and an email field', async () => {
    const h = createHarness()
    const { path } = await start(h)
    const res = await h.browser().fetch(path)
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('Connect Test App to Steve MCP?')
    expect(html).toContain('its name is not verified')
    expect(html).toContain('<strong>localhost</strong>')
    expect(html).toContain('This sends access to an app on your computer.')
    expect(html).toContain('Read orders, deliveries, stock, products and reports in Steve')
    expect(html).toContain('Stay connected without signing in again')
    expect(html).toContain('name="email"')
  })

  it('leaves out the loopback warning for a web redirect', async () => {
    const h = createHarness()
    const { path } = await start(h, { redirectUri: 'https://app.example/callback' })
    const html = await (await h.browser().fetch(path)).text()
    expect(html).not.toContain('an app on your computer')
    expect(html).toContain('<strong>app.example</strong>')
  })

  it('names the publisher of a client that publishes a metadata document (CIMD)', async () => {
    const h = createHarness()
    const clientId = 'https://app.example/oauth/client.json'
    server.use(
      http.get(clientId, () =>
        HttpResponse.json({
          client_id: clientId,
          client_name: 'Published App',
          redirect_uris: [REDIRECT_URI],
          token_endpoint_auth_method: 'none',
        }),
      ),
    )
    const { challenge } = await pkce()
    const html = await (await h.browser().fetch(authorizePath(clientId, challenge))).text()
    expect(html).toContain('Connect Published App')
    expect(html).toContain('Published by <strong>app.example</strong>')
  })

  it('explains a metadata document that cannot be loaded', async () => {
    const h = createHarness()
    const clientId = 'https://app.example/oauth/missing.json'
    server.use(http.get(clientId, () => new HttpResponse(null, { status: 404 })))
    const { challenge } = await pkce()
    const res = await h.browser().fetch(authorizePath(clientId, challenge))
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('This app could not be verified')
  })

  it('shows an error page for an unknown client', async () => {
    const h = createHarness()
    const { challenge } = await pkce()
    const res = await h.browser().fetch(authorizePath('no-such-client', challenge))
    expect(res.status).toBe(400)
    expect(await res.text()).toContain('Could not connect the app')
  })

  it('sends errors back to a known client when it can', async () => {
    const h = createHarness()
    const { path } = await start(h)
    const res = await h.browser().fetch(path.replace('response_type=code', 'response_type=token'))
    expect(res.status).toBe(302)
    const location = new URL(res.headers.get('Location') ?? '')
    expect(`${location.origin}${location.pathname}`).toBe(REDIRECT_URI)
    expect(location.searchParams.get('error')).toEqual(expect.any(String))
  })

  it('answers 405 to other methods', async () => {
    const h = createHarness()
    const { path } = await start(h)
    const res = await h.browser().fetch(path, { method: 'PUT' })
    expect(res.status).toBe(405)
  })
})

describe('POST /authorize', () => {
  it('returns access_denied on Cancel', async () => {
    const h = createHarness()
    const { path } = await start(h)
    const browser = h.browser()
    const handle = handleFrom(await (await browser.fetch(path)).text())
    const res = await browser.fetch(path, { form: { handle, decision: 'deny' } })
    expect(res.status).toBe(302)
    expect(new URL(res.headers.get('Location') ?? '').searchParams.get('error')).toBe('access_denied')
    expect(h.mails).toHaveLength(0)
  })

  it('asks again with a fresh form when the email is not valid', async () => {
    const h = createHarness()
    const { path } = await start(h)
    const browser = h.browser()
    const handle = handleFrom(await (await browser.fetch(path)).text())
    const res = await browser.fetch(path, { form: { handle, decision: 'approve', email: 'not-an-email' } })
    expect(res.status).toBe(400)
    const html = await res.text()
    expect(html).toContain('Enter a valid email address.')
    const fresh = handleFrom(html)
    expect(fresh).not.toBe(handle)
    const retry = await browser.fetch(path, { form: { handle: fresh, decision: 'approve', email: 'ops@example.com' } })
    expect(retry.status).toBe(200)
    expect(h.mails).toHaveLength(1)
  })

  it('refuses a form without its handle', async () => {
    const h = createHarness()
    const { path } = await start(h)
    const res = await h.browser().fetch(path, { form: { decision: 'deny' } })
    expect(res.status).toBe(400)
  })

  it('refuses a form from another browser', async () => {
    const h = createHarness()
    const { path } = await start(h)
    const handle = handleFrom(await (await h.browser().fetch(path)).text())
    const res = await h.browser().fetch(path, { form: { handle, decision: 'approve', email: 'ops@example.com' } })
    expect(res.status).toBe(400)
    expect(h.mails).toHaveLength(0)
  })

  it('finishes at once when this browser is already signed in, adding steve:read', async () => {
    const h = createHarness()
    const browser = h.browser()
    await browser.fetch('/login', { form: { email: 'ops@example.com' } })
    await browser.fetch('/auth/magic', { form: { token: h.mails[0].token } })
    const { clientId, verifier, path } = await start(h, { scope: 'offline_access' })
    const page = await (await browser.fetch(path)).text()
    expect(page).toContain('Signed in as <strong>ops@example.com</strong>')
    const res = await browser.fetch(path, { form: { handle: handleFrom(page), decision: 'approve' } })
    expect(res.status).toBe(302)
    expect(h.mails).toHaveLength(1)
    const tokens = await exchangeCode(h, res.headers.get('Location') ?? '', clientId, verifier)
    expect(String(tokens.scope).split(' ').sort()).toEqual(['offline_access', 'steve:read'])
  })

  it('stores the approved request with the sign-in link and finishes after it', async () => {
    const h = createHarness()
    const browser = h.browser()
    const { clientId, verifier, path } = await start(h)
    const handle = handleFrom(await (await browser.fetch(path)).text())
    await browser.fetch(path, { form: { handle, decision: 'approve', email: 'ops@example.com' } })
    expect(h.d1.rows('magic_link_tokens')[0].purpose).toBe('oauth')
    const done = await browser.fetch('/auth/magic', { form: { token: h.mails[0].token } })
    expect(done.status).toBe(302)
    const location = new URL(done.headers.get('Location') ?? '')
    expect(location.searchParams.get('state')).toBe('state-123')
    expect(location.searchParams.get('iss')).toBe(BASE)
    const tokens = await exchangeCode(h, location.toString(), clientId, verifier)
    expect(tokens.access_token).toEqual(expect.any(String))
  })
})

describe('handleAuthorize', () => {
  it('lets unexpected errors through', async () => {
    const s = {
      oauth: {
        parseAuthRequest: async () => {
          throw new Error('boom')
        },
      },
    } as unknown as Services
    await expect(handleAuthorize(s, new Request(`${BASE}/authorize`))).rejects.toThrow('boom')
  })
})
