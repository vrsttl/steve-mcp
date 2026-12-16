import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { describe, expect, it, vi } from 'vitest'

import { devEnvFull } from './fixtures/tenant.fixture.js'

// McpAgent needs the Workers runtime (Durable Objects); the routing and the
// agent's own methods are tested here against a stand-in base class. The real
// class runs in test/integration/worker.int.test.ts.
const serveFetch = vi.hoisted(() => vi.fn(async () => new Response('from mcp')))
vi.mock('agents/mcp', () => ({
  McpAgent: class {
    static serve = vi.fn(() => ({ fetch: serveFetch }))
  },
}))

const { SteveMcp, clientFactoryFor, default: worker, route } = await import('../src/index.js')
const { jsonLogger } = await import('../src/logger.js')

const env = devEnvFull as unknown as Env
const AUTH = { Authorization: `Bearer ${devEnvFull.DEV_API_TOKEN}` }

function ctx(): ExecutionContext {
  return { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function bodyOf(res: Response): Promise<any> {
  return res.json()
}

describe('worker routing', () => {
  it('answers health checks', async () => {
    for (const path of ['/', '/health']) {
      const res = await worker.fetch(new Request(`https://mcp.example${path}`), env, ctx())
      expect(await bodyOf(res)).toMatchObject({ name: 'steve-mcp', status: 'ok' })
    }
  })

  it('rejects /mcp without a valid token', async () => {
    const res = await worker.fetch(new Request('https://mcp.example/mcp', { method: 'POST' }), env, ctx())
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toBe('Bearer')
    expect(serveFetch).not.toHaveBeenCalled()
  })

  it('hands an authenticated /mcp request to the agent with only the tenant id as props', async () => {
    const context = ctx()
    const res = await worker.fetch(new Request('https://mcp.example/mcp', { method: 'POST', headers: AUTH }), env, context)
    expect(await res.text()).toBe('from mcp')
    expect((context as unknown as { props: unknown }).props).toEqual({ tenantId: 'acme' })
    expect(serveFetch).toHaveBeenCalledOnce()
  })

  it('routes sub-paths of /mcp to the given handler', async () => {
    const mcpFetch = vi.fn(async () => new Response('sub'))
    const res = await route(new Request('https://mcp.example/mcp/message', { headers: AUTH }), env, ctx(), mcpFetch)
    expect(await res.text()).toBe('sub')
  })

  it('serves the REST routes', async () => {
    const spec = await worker.fetch(new Request('https://mcp.example/api/openapi.json'), env, ctx())
    expect((await bodyOf(spec)).openapi).toBe('3.1.0')
    const tool = await worker.fetch(
      new Request('https://mcp.example/api/tools/api_budget_status', { method: 'POST', headers: AUTH }),
      env,
      ctx(),
    )
    expect((await bodyOf(tool)).result).toMatchObject({ env: 'sandbox', ordersPer14Days: 40 })
  })

  it('answers 404 elsewhere', async () => {
    const res = await worker.fetch(new Request('https://mcp.example/nope'), env, ctx())
    expect(res.status).toBe(404)
    expect((await bodyOf(res)).error.code).toBe('not_found')
  })
})

describe('SteveMcp', () => {
  function agent(props: unknown) {
    const instance = new SteveMcp(...([] as unknown as ConstructorParameters<typeof SteveMcp>))
    Object.assign(instance, { env, props })
    return instance
  }

  it('registers every tool on init', async () => {
    const instance = agent({ tenantId: 'acme' })
    await instance.init()
    const registered = (instance.server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools
    expect(Object.keys(registered)).toHaveLength(22)
    const client = new Client({ name: 't', version: '0' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([instance.server.connect(serverTransport), client.connect(clientTransport)])
    const result = (await client.callTool({ name: 'api_budget_status', arguments: {} })) as { content: Array<{ text: string }> }
    expect(JSON.parse(result.content[0].text)).toMatchObject({ env: 'sandbox', ordersPer14Days: 40 })
  })

  it('loads the session tenant for each call', async () => {
    const instance = agent({ tenantId: 'acme' })
    expect((await instance.toolDeps()).tenant.tenantId).toBe('acme')
    Object.assign(instance, { env: { ...devEnvFull, DEV_TENANT_ID: 'renamed' } })
    await expect(instance.toolDeps()).rejects.toMatchObject({ code: 'unauthorized' })
  })

  it('refuses a session without a known tenant', async () => {
    await expect(agent(undefined).toolDeps()).rejects.toMatchObject({ code: 'unauthorized' })
    await expect(agent({ tenantId: 'other' }).toolDeps()).rejects.toMatchObject({ code: 'unauthorized' })
  })

  it('builds clients that cache tokens in the TOKEN_CACHE binding', async () => {
    const kv = { get: vi.fn(async () => ({ accessToken: 'cached', expiresAt: Date.now() + 3_600_000 })), put: vi.fn(), delete: vi.fn() }
    const factory = clientFactoryFor({ ...env, TOKEN_CACHE: kv } as unknown as Env)
    const client = factory({ tenantId: 't', credentials: { prod: { clientId: 'a', clientSecret: 'b', shopCode: 'S' } }, settings: { ordersPer14Days: 0 } }, 'prod')
    expect(await client.getAccessToken()).toBe('cached')
    expect(kv.get).toHaveBeenCalledWith(expect.stringMatching(/^steve-token:t:prod:/), 'json')
  })
})

describe('jsonLogger', () => {
  it('writes one JSON line per event without error messages', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    jsonLogger.info?.('steve.token.fetched', { status: 200 })
    jsonLogger.warn?.('steve.request.retry')
    jsonLogger.error?.('steve.request.failed', new TypeError('secret'), { status: 500 })
    jsonLogger.error?.('steve.request.failed', 'plain')
    expect(JSON.parse(log.mock.calls[0][0])).toEqual({ level: 'info', event: 'steve.token.fetched', status: 200 })
    expect(JSON.parse(warn.mock.calls[0][0])).toEqual({ level: 'warn', event: 'steve.request.retry' })
    expect(JSON.parse(error.mock.calls[0][0])).toEqual({
      level: 'error',
      event: 'steve.request.failed',
      errorKind: 'TypeError',
      status: 500,
    })
    expect(JSON.parse(error.mock.calls[1][0]).errorKind).toBe('string')
    vi.restoreAllMocks()
  })
})
