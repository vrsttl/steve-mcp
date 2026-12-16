/**
 * End-to-end through the real Workers runtime (workerd via wrangler): the
 * OAuth provider, D1 (local, real migrations), KV, the email sign-in and
 * Streamable HTTP at /mcp. An MCP client registers, signs in by email, gets
 * a real OAuth access token and lists and calls tools with it.
 * Brevo is a local HTTP server that captures the email; no Steve call is
 * made (a new tenant has no credentials), so no network is needed.
 *
 * @cloudflare/vitest-pool-workers is not used: its current release (0.23)
 * requires vitest 4, and this repo is on vitest 5.
 */

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { unstable_dev, type Unstable_DevWorker } from 'wrangler'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { MASTER_KEY } from '../helpers/keys.js'
import { pkce } from '../helpers/worker.js'

const REDIRECT_URI = 'http://localhost:33418/callback'
const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
let PUBLIC: string
let RESOURCE: string

/**
 * wrangler.jsonc minus the custom-domain route: with a route, wrangler dev
 * presents requests under that host over plain http, which the OAuth provider
 * (rightly) refuses as a resource. Without it the Worker sees the loopback
 * origin, where http is allowed. Everything else is the real config.
 */
function testConfig(dir: string): string {
  const source = readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')
  const config = JSON.parse(source) as Record<string, unknown> & { d1_databases: Array<Record<string, unknown>> }
  delete config.routes
  delete config.$schema
  config.main = join(ROOT, 'src/index.ts')
  config.d1_databases = config.d1_databases.map((db) => ({ ...db, migrations_dir: join(ROOT, 'migrations') }))
  const path = join(dir, 'wrangler.json')
  writeFileSync(path, JSON.stringify(config))
  return path
}

let worker: Unstable_DevWorker
let brevo: Server
let persistTo: string
let base: string
const mails: Array<{ to: string; text: string }> = []

function listen(server: Server, port = 0): Promise<number> {
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))
}

async function freePort(): Promise<number> {
  const probe = createServer()
  const port = await listen(probe)
  await new Promise((resolve) => probe.close(resolve))
  return port
}

beforeAll(async () => {
  persistTo = mkdtempSync(join(tmpdir(), 'steve-mcp-int-'))
  const config = testConfig(persistTo)
  execFileSync('pnpm', ['exec', 'wrangler', 'd1', 'migrations', 'apply', 'DB', '--local', '--config', config, '--persist-to', persistTo], {
    cwd: ROOT,
    env: { ...process.env, CI: '1' },
    stdio: 'ignore',
  })
  brevo = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      const parsed = JSON.parse(body) as { to: Array<{ email: string }>; textContent: string }
      mails.push({ to: parsed.to[0].email, text: parsed.textContent })
      res.writeHead(201, { 'Content-Type': 'application/json' }).end('{"messageId":"<m@local>"}')
    })
  })
  const brevoPort = await listen(brevo)
  const port = await freePort()
  base = `http://127.0.0.1:${port}`
  PUBLIC = base
  RESOURCE = `${base}/mcp`
  worker = await unstable_dev(join(ROOT, 'src/index.ts'), {
    config,
    port,
    ip: '127.0.0.1',
    persistTo,
    vars: {
      PUBLIC_URL: PUBLIC,
      MASTER_KEY,
      BREVO_API_KEY: 'xkeysib-local',
      BREVO_API_URL: `http://127.0.0.1:${brevoPort}/v3`,
    },
    logLevel: 'error',
    experimental: { disableExperimentalWarning: true },
  })
}, 90_000)

afterAll(async () => {
  // beforeAll may have failed part-way: clean up only what exists.
  await worker?.stop()
  if (brevo) await new Promise((resolve) => brevo.close(resolve))
  if (persistTo) rmSync(persistTo, { recursive: true, force: true })
})

/** name=value pairs from Set-Cookie into a jar. */
function cookiesFrom(res: Response, jar: Map<string, string>): void {
  for (const cookie of res.headers.getSetCookie()) {
    const pair = cookie.split(';')[0]
    const eq = pair.indexOf('=')
    jar.set(pair.slice(0, eq), pair.slice(eq + 1))
  }
}

function cookieHeader(jar: Map<string, string>): string {
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
}

async function signInAndGetToken(email: string): Promise<string> {
  const registered = await fetch(`${base}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Integration', redirect_uris: [REDIRECT_URI], token_endpoint_auth_method: 'none' }),
  })
  expect(registered.status).toBe(201)
  const { client_id: clientId } = (await registered.json()) as { client_id: string }
  const { verifier, challenge } = await pkce()
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'int',
    scope: 'steve:read',
    resource: RESOURCE,
  })
  const jar = new Map<string, string>()
  const consent = await fetch(`${base}/authorize?${params}`)
  cookiesFrom(consent, jar)
  const handle = /name="handle" value="([^"]+)"/.exec(await consent.text())![1]

  const sent = await fetch(`${base}/authorize?${params}`, {
    method: 'POST',
    headers: { Cookie: cookieHeader(jar) },
    body: new URLSearchParams({ handle, decision: 'approve', email }),
  })
  expect(sent.status).toBe(200)
  cookiesFrom(sent, jar)
  const link = /https?:\/\/\S+\/auth\/magic\?token=\S+/.exec(mails[mails.length - 1].text)![0]
  const token = new URL(link).searchParams.get('token')!

  // GET shows the button only; POST signs in and redirects to the app.
  const shown = await fetch(`${base}/auth/magic?token=${token}`, { headers: { Cookie: cookieHeader(jar) } })
  expect(await shown.text()).toContain('Sign in</button>')
  const done = await fetch(`${base}/auth/magic`, {
    method: 'POST',
    headers: { Cookie: cookieHeader(jar) },
    body: new URLSearchParams({ token }),
    redirect: 'manual',
  })
  expect(done.status).toBe(302)
  const code = new URL(done.headers.get('Location')!).searchParams.get('code')!

  const tokens = await fetch(`${base}/oauth/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
      resource: RESOURCE,
    }),
  })
  expect(tokens.status).toBe(200)
  return ((await tokens.json()) as { access_token: string }).access_token
}

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: 'integration', version: '0.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  })
  await client.connect(transport)
  return client
}

describe('worker in workerd', () => {
  it('publishes OAuth discovery for /mcp', async () => {
    const meta = await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)
    expect(await meta.json()).toMatchObject({ resource: RESOURCE, authorization_servers: [base] })
    const as = await fetch(`${base}/.well-known/oauth-authorization-server`)
    expect(await as.json()).toMatchObject({ issuer: PUBLIC, registration_endpoint: `${PUBLIC}/oauth/register` })
  })

  it('signs in by email and serves MCP with the OAuth token', async () => {
    const accessToken = await signInAndGetToken('int@example.com')
    expect(mails[0].to).toBe('int@example.com')
    const client = await connect(accessToken)
    const { tools } = await client.listTools()
    expect(tools).toHaveLength(22)
    const result = (await client.callTool({ name: 'api_budget_status', arguments: {} })) as {
      isError?: boolean
      content: Array<{ text: string }>
    }
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.content[0].text).error.code).toBe('no_credentials')
    await client.close()
  }, 30_000)

  it('rejects MCP without a valid token', async () => {
    await expect(connect('wrong')).rejects.toThrow()
    const res = await fetch(`${base}/mcp`, { method: 'POST' })
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toContain('resource_metadata')
  })

  it('serves OpenAPI and refuses REST without an API key', async () => {
    const spec = await fetch(`${base}/api/openapi.json`)
    expect(((await spec.json()) as { openapi: string }).openapi).toBe('3.1.0')
    const res = await fetch(`${base}/api/tools/api_budget_status`, { method: 'POST' })
    expect(res.status).toBe(401)
  })
})
