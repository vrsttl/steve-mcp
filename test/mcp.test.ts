import { getOAuthApi } from '@cloudflare/workers-oauth-provider'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { providerOptions } from '../src/index.js'
import { isMcpProps } from '../src/mcp.js'
import { saveCredentials } from '../src/store/tenants.js'
import { testKeyring } from './helpers/keys.js'
import { BASE, REDIRECT_URI, RESOURCE, connectApp, createHarness, exchangeCode, mcpClient, pkce, registerClient, type Harness } from './helpers/worker.js'
import { TOKEN_URL, json, server, steveGet, useMsw } from './helpers/steve.js'

useMsw()

async function getJson(h: Harness, path: string, init?: RequestInit): Promise<{ status: number; headers: Headers; body: any }> {
  const res = await h.fetch(new Request(`${BASE}${path}`, init))
  return { status: res.status, headers: res.headers, body: await res.json() }
}

/** Mint a token directly through the provider's helpers, with chosen scopes and props. */
async function mintToken(h: Harness, scope: string[], props: unknown, userId = 'usr_direct'): Promise<string> {
  const clientId = await registerClient(h)
  const { verifier, challenge } = await pkce()
  const oauth = getOAuthApi(providerOptions(BASE), h.env)
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 's',
    resource: RESOURCE,
  })
  const request = await oauth.parseAuthRequest(new Request(`${BASE}/authorize?${params}`))
  const { redirectTo } = await oauth.completeAuthorization({ request, userId, metadata: {}, scope, props })
  return String((await exchangeCode(h, redirectTo, clientId, verifier)).access_token)
}

describe('OAuth discovery', () => {
  it('publishes authorization server metadata with DCR, CIMD, PKCE S256 and our scopes', async () => {
    const h = createHarness()
    const { status, body } = await getJson(h, '/.well-known/oauth-authorization-server')
    expect(status).toBe(200)
    expect(body).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/authorize`,
      token_endpoint: `${BASE}/oauth/token`,
      registration_endpoint: `${BASE}/oauth/register`,
      scopes_supported: ['steve:read', 'steve:write', 'offline_access'],
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
    })
    expect(body.token_endpoint_auth_methods_supported).toContain('none')
  })

  it('publishes protected resource metadata for /mcp', async () => {
    const h = createHarness()
    const { status, body } = await getJson(h, '/.well-known/oauth-protected-resource/mcp')
    expect(status).toBe(200)
    expect(body).toMatchObject({
      resource: RESOURCE,
      authorization_servers: [BASE],
      scopes_supported: ['steve:read'],
    })
  })

  it('challenges an unauthenticated /mcp request with the resource metadata URL', async () => {
    const h = createHarness()
    const res = await h.fetch(new Request(RESOURCE, { method: 'POST' }))
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`)
  })

  it('registers public clients dynamically', async () => {
    const h = createHarness()
    expect(await registerClient(h)).toEqual(expect.any(String))
  })
})

describe('/mcp with a real OAuth token', () => {
  it('lists and calls the tools for the signed-in tenant', async () => {
    const h = createHarness()
    const { accessToken } = await connectApp(h, 'ops@example.com')
    const client = await mcpClient(h, accessToken)
    const { tools } = await client.listTools()
    expect(tools).toHaveLength(22)
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true)
    const result = (await client.callTool({ name: 'api_budget_status', arguments: {} })) as { isError?: boolean; content: Array<{ text: string }> }
    // A new tenant has no Steve credentials yet.
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.content[0].text).error.code).toBe('no_credentials')
    await client.close()
  })

  it('rejects a token without steve:read with a step-up challenge', async () => {
    const h = createHarness()
    const token = await mintToken(h, ['offline_access'], { tenantId: 't', userId: 'u' })
    const res = await h.fetch(new Request(RESOURCE, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }))
    expect(res.status).toBe(403)
    expect(res.headers.get('WWW-Authenticate')).toContain('insufficient_scope')
    expect(res.headers.get('WWW-Authenticate')).toContain('steve:read')
  })

  it('rejects a grant whose props are not a tenant binding', async () => {
    const h = createHarness()
    const token = await mintToken(h, ['steve:read'], { something: 'else' })
    const res = await h.fetch(new Request(RESOURCE, { method: 'POST', headers: { Authorization: `Bearer ${token}` } }))
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toContain('error="invalid_token"')
    expect(res.headers.get('WWW-Authenticate')).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`)
  })

  it('rejects a grant once its user no longer belongs to the tenant', async () => {
    const h = createHarness()
    const { accessToken } = await connectApp(h, 'ops@example.com')
    h.d1.db.prepare("INSERT INTO tenants (id, created_at) VALUES ('ten_other', 0)").run()
    h.d1.db.prepare("UPDATE users SET tenant_id = 'ten_other'").run()
    const res = await h.fetch(new Request(RESOURCE, { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` } }))
    expect(res.status).toBe(401)
  })

  it('reports a tenant that disappears between the request check and the tool call as unauthorized', async () => {
    const h = createHarness()
    const { accessToken } = await connectApp(h, 'ops@example.com')
    const client = await mcpClient(h, accessToken)
    // Each request checks membership first; drop the tenant's row only for the tool's own load.
    const original = h.d1.prepare.bind(h.d1)
    h.d1.prepare = ((sql: string) =>
      sql.startsWith('SELECT id, orders_override FROM tenants') ? original(`${sql} AND 0`) : original(sql)) as typeof h.d1.prepare
    const result = (await client.callTool({ name: 'stock_get', arguments: { productNumbers: ['x'] } })) as {
      isError?: boolean
      content: Array<{ text: string }>
    }
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.content[0].text).error.code).toBe('unauthorized')
  })
})

describe('tenant isolation', () => {
  it("uses only the token's own tenant credentials, never another tenant's", async () => {
    const h = createHarness()
    const keyring = await testKeyring()
    const a = await connectApp(h, 'a@example.com')
    const b = await connectApp(h, 'b@example.com')
    const users = h.d1.rows('users') as Array<{ email: string; tenant_id: string }>
    const tenantOf = (email: string) => users.find((u) => u.email === email)!.tenant_id
    await saveCredentials(h.env.DB, keyring, tenantOf('a@example.com'), 'sandbox', { clientId: 'client-a', clientSecret: 'secret-a', shopCode: 'SHOPA' })
    await saveCredentials(h.env.DB, keyring, tenantOf('b@example.com'), 'sandbox', { clientId: 'client-b', clientSecret: 'secret-b', shopCode: 'SHOPB' })

    const stockUrls = steveGet('/stock', () => json({ data: [] }))
    const tokenRequests: string[] = []
    // Registered after steveGet, so it wins over steveGet's token handler.
    server.use(
      http.post(TOKEN_URL.sandbox, async ({ request }) => {
        tokenRequests.push(`${request.headers.get('Authorization') ?? ''} ${await request.text()}`)
        return HttpResponse.json({ access_token: 'steve-tok', token_type: 'Bearer', expires_in: 3600 })
      }),
    )

    const clientB = await mcpClient(h, b.accessToken)
    await clientB.callTool({ name: 'stock_get', arguments: { productNumbers: ['x'] } })
    expect(tokenRequests).toHaveLength(1)
    const decoded = tokenRequests[0].includes('Basic ') ? atob(tokenRequests[0].split('Basic ')[1].split(' ')[0]) : tokenRequests[0]
    expect(decoded).toContain('client-b')
    expect(decoded).not.toContain('client-a')
    expect(stockUrls[0].search).toContain('SHOPB')
    expect(stockUrls[0].search).not.toContain('SHOPA')

    const clientA = await mcpClient(h, a.accessToken)
    await clientA.callTool({ name: 'stock_get', arguments: { productNumbers: ['x'] } })
    expect(tokenRequests).toHaveLength(2)
    const decodedA = tokenRequests[1].includes('Basic ') ? atob(tokenRequests[1].split('Basic ')[1].split(' ')[0]) : tokenRequests[1]
    expect(decodedA).toContain('client-a')
    expect(stockUrls).toHaveLength(2)
    expect(stockUrls[1].search).toContain('SHOPA')
    expect(stockUrls[1].search).not.toContain('SHOPB')
    // Each tenant's cached Steve token lives under its own prefix.
    const keys = [...h.tokenCache.data.keys()]
    expect(keys.filter((k) => k.includes(encodeURIComponent(tenantOf('a@example.com'))))).toHaveLength(1)
    expect(keys.filter((k) => k.includes(encodeURIComponent(tenantOf('b@example.com'))))).toHaveLength(1)
  })
})

describe('isMcpProps', () => {
  it('accepts only string tenant and user ids', () => {
    expect(isMcpProps({ tenantId: 't', userId: 'u' })).toBe(true)
    for (const bad of [null, undefined, {}, { tenantId: 't' }, { tenantId: 1, userId: 'u' }]) expect(isMcpProps(bad)).toBe(false)
  })
})
