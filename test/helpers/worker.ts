/**
 * Runs the whole Worker (OAuthProvider, app, /mcp) in Node with D1 on
 * node:sqlite, KV in memory, Brevo and Steve mocked through MSW. Browsers keep
 * their own cookies, so tests can play the user, a mail scanner or a second
 * device.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { http, HttpResponse } from 'msw'
import { vi } from 'vitest'

import { BREVO_API_URL } from '../../src/email.js'
import worker from '../../src/index.js'
import { SqliteD1 } from './d1.js'
import { MASTER_KEY } from './keys.js'
import { MemoryKv } from './kv.js'
import { FakeRateLimiter } from './rate-limit.js'
import { server } from './steve.js'

export const BASE = 'https://steve-mcp.pizzamania.store'
export const RESOURCE = `${BASE}/mcp`
export const REDIRECT_URI = 'http://localhost:33418/callback'
/** The client IP a Browser sends in CF-Connecting-IP unless told otherwise. */
export const BROWSER_IP = '198.51.100.7'

export interface Mail {
  to: string
  subject: string
  text: string
  html: string
  link: string
  token: string
}

export interface Harness {
  env: Env
  d1: SqliteD1
  tokenCache: MemoryKv
  oauthKv: MemoryKv
  mails: Mail[]
  /** Stand-ins for the Rate Limiting bindings (limits as in wrangler.jsonc). */
  limiters: { signin: FakeRateLimiter; credentialSave: FakeRateLimiter }
  fetch(request: Request): Promise<Response>
  /** A browser behind `ip` (sent as CF-Connecting-IP); null sends no such header. */
  browser(ip?: string | null): Browser
}

/** Capture Brevo emails (registers an MSW handler for this test). */
export function mailbox(status = 201): Mail[] {
  const mails: Mail[] = []
  server.use(
    http.post(`${BREVO_API_URL}/smtp/email`, async ({ request }) => {
      const body = (await request.json()) as { to: Array<{ email: string }>; subject: string; textContent: string; htmlContent: string }
      const link = /https:\/\/\S+\/auth\/magic\?token=\S+/.exec(body.textContent)?.[0] ?? ''
      mails.push({
        to: body.to[0].email,
        subject: body.subject,
        text: body.textContent,
        html: body.htmlContent,
        link,
        token: new URL(link).searchParams.get('token') ?? '',
      })
      return HttpResponse.json({ messageId: '<m@brevo>' }, { status })
    }),
  )
  return mails
}

export function createHarness(overrides: Partial<Record<string, unknown>> = {}): Harness {
  const d1 = new SqliteD1()
  const tokenCache = new MemoryKv()
  const oauthKv = new MemoryKv()
  const limiters = { signin: new FakeRateLimiter(10), credentialSave: new FakeRateLimiter(5) }
  const env = {
    DB: d1.asD1(),
    TOKEN_CACHE: tokenCache,
    OAUTH_KV: oauthKv,
    MASTER_KEY,
    BREVO_API_KEY: 'xkeysib-test',
    PUBLIC_URL: BASE,
    SIGNIN_IP_LIMITER: limiters.signin,
    CREDENTIAL_SAVE_LIMITER: limiters.credentialSave,
    ...overrides,
  } as unknown as Env
  const mails = mailbox()
  const harness: Harness = {
    env,
    d1,
    tokenCache,
    oauthKv,
    mails,
    limiters,
    fetch: (request) => {
      // The Workers runtime always sets Host; Node's Request does not. (Copy as
      // entries: the global Headers in this test environment drops Cookie.)
      const entries = [...request.headers]
      if (!request.headers.has('host')) entries.push(['host', new URL(request.url).host])
      const withHost = new Request(request, { headers: entries }) as Parameters<typeof worker.fetch>[0]
      return worker.fetch(withHost, env, { waitUntil: vi.fn(), passThroughOnException: vi.fn(), props: {} } as unknown as ExecutionContext)
    },
    browser: (ip = BROWSER_IP) => new Browser(harness, ip),
  }
  return harness
}

/** A browser: keeps cookies, never follows redirects. */
export class Browser {
  readonly cookies = new Map<string, string>()

  constructor(
    private readonly harness: Harness,
    readonly ip: string | null = BROWSER_IP,
  ) {}

  async fetch(path: string, init: RequestInit & { form?: Record<string, string> } = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (this.ip !== null) headers.set('CF-Connecting-IP', this.ip)
    if (this.cookies.size > 0) {
      headers.set('Cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '))
    }
    const { form, ...rest } = init
    const request = new Request(path.startsWith('http') ? path : `${BASE}${path}`, {
      ...rest,
      method: form ? 'POST' : (rest.method ?? 'GET'),
      headers,
      body: form ? new URLSearchParams(form) : rest.body,
      redirect: 'manual',
    })
    const response = await this.harness.fetch(request)
    for (const cookie of response.headers.getSetCookie()) {
      const [pair, ...attributes] = cookie.split(';').map((part) => part.trim())
      const eq = pair.indexOf('=')
      const name = pair.slice(0, eq)
      const expired = attributes.some((a) => /^max-age=0$/i.test(a))
      if (expired) this.cookies.delete(name)
      else this.cookies.set(name, pair.slice(eq + 1))
    }
    return response
  }
}

export function handleFrom(html: string): string {
  const match = /name="handle" value="([^"]+)"/.exec(html)
  if (!match) throw new Error(`no consent handle in page: ${html.slice(0, 400)}`)
  return match[1]
}

export function csrfFrom(html: string): string {
  const match = /name="csrf" value="([^"]+)"/.exec(html)
  if (!match) throw new Error('no csrf token in page')
  return match[1]
}

export async function registerClient(h: Harness, redirectUri = REDIRECT_URI): Promise<string> {
  const res = await h.fetch(
    new Request(`${BASE}/oauth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Test App',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
      }),
    }),
  )
  if (res.status !== 201) throw new Error(`registration failed: ${res.status} ${await res.text()}`)
  return ((await res.json()) as { client_id: string }).client_id
}

export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = 'v'.repeat(20) + crypto.randomUUID() + crypto.randomUUID()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return { verifier, challenge }
}

export function authorizePath(clientId: string, challenge: string, options: { scope?: string; redirectUri?: string } = {}): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: options.redirectUri ?? REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'state-123',
    scope: options.scope ?? 'steve:read offline_access',
    resource: RESOURCE,
  })
  return `/authorize?${params}`
}

/** Open /authorize, enter the email, open the emailed link and press Sign in. Returns the final response. */
export async function signInThroughEmail(h: Harness, browser: Browser, path: string, email: string): Promise<Response> {
  const page = await browser.fetch(path)
  const handle = handleFrom(await page.text())
  const sent = await browser.fetch(path, { form: { handle, decision: 'approve', email } })
  if (sent.status !== 200) throw new Error(`sign-in not started: ${sent.status} ${(await sent.text()).replace(/\s+/g, ' ').slice(-900)}`)
  const mail = h.mails[h.mails.length - 1]
  await browser.fetch(mail.link)
  return browser.fetch('/auth/magic', { form: { token: mail.token } })
}

export async function exchangeCode(h: Harness, location: string, clientId: string, verifier: string): Promise<Record<string, unknown>> {
  const code = new URL(location).searchParams.get('code') ?? ''
  const res = await h.fetch(
    new Request(`${BASE}/oauth/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier,
        resource: RESOURCE,
      }),
    }),
  )
  if (res.status !== 200) throw new Error(`token exchange failed: ${res.status} ${await res.text()}`)
  return (await res.json()) as Record<string, unknown>
}

/** Full MCP client connection: register, sign in by email, exchange the code. */
export async function connectApp(
  h: Harness,
  email: string,
  browser: Browser = h.browser(),
): Promise<{ accessToken: string; refreshToken: string; clientId: string; browser: Browser }> {
  const clientId = await registerClient(h)
  const { verifier, challenge } = await pkce()
  const done = await signInThroughEmail(h, browser, authorizePath(clientId, challenge), email)
  const tokens = await exchangeCode(h, done.headers.get('Location') ?? '', clientId, verifier)
  return { accessToken: String(tokens.access_token), refreshToken: String(tokens.refresh_token), clientId, browser }
}

/** An MCP SDK client talking to /mcp through the harness. */
export async function mcpClient(h: Harness, accessToken: string): Promise<Client> {
  const client = new Client({ name: 'test-client', version: '0.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
    fetch: (url, init) => h.fetch(new Request(url, init)),
  })
  await client.connect(transport)
  return client
}
