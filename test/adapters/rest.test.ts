import { validate } from '@readme/openapi-parser'
import { describe, expect, it } from 'vitest'

import { handleRest, type RestDeps } from '../../src/adapters/rest.js'
import { buildOpenApi } from '../../src/adapters/openapi.js'
import { createBudgetTracker } from '../../src/budget.js'
import { createClientFactory } from '../../src/steve-client.js'
import { bearerToken } from '../../src/tenant.js'
import { TOOLS } from '../../src/tools/registry.js'
import { bothEnvTenant } from '../fixtures/tenant.fixture.js'
import { json, steveGet, useMsw } from '../helpers/steve.js'

useMsw()

const API_KEY = 'smcp_test-key'
const AUTH = { Authorization: `Bearer ${API_KEY}` }

const deps: RestDeps = {
  resolveTenant: async (request) => (bearerToken(request) === API_KEY ? bothEnvTenant : undefined),
  createClient: createClientFactory({ maxAttempts: 1 }),
  budget: createBudgetTracker(),
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function bodyOf(res: Response | undefined): Promise<any> {
  return res?.json()
}

function post(path: string, body?: string, headers: Record<string, string> = AUTH): Request {
  return new Request(`https://mcp.example${path}`, { method: 'POST', headers, body })
}

describe('REST adapter', () => {
  it('runs a tool and wraps the answer in result', async () => {
    steveGet('/stock', () => json({ data: [{ productNumber: 'x', available: 1 }] }))
    const res = await handleRest(post('/api/tools/stock_get', JSON.stringify({ productNumbers: ['x'] })), deps)
    expect(res?.status).toBe(200)
    expect(await bodyOf(res)).toEqual({ env: 'sandbox', result: { count: 1, stock: [{ productNumber: 'x', available: 1 }] } })
  })

  it('treats an empty body as no input', async () => {
    const res = await handleRest(post('/api/tools/api_budget_status'), deps)
    expect(res?.status).toBe(200)
    expect((await bodyOf(res)).result.env).toBe('sandbox')
  })

  it('maps tool errors to HTTP status codes', async () => {
    const invalid = await handleRest(post('/api/tools/stock_get', '{}'), deps)
    expect(invalid?.status).toBe(400)
    expect((await bodyOf(invalid)).error.code).toBe('invalid_input')
    const unknown = await handleRest(post('/api/tools/no_such_tool', '{}'), deps)
    expect(unknown?.status).toBe(404)
  })

  it('sets Retry-After when Steve asks callers to wait', async () => {
    steveGet('/stock', () => new Response('{}', { status: 429, headers: { 'Retry-After': '90' } }))
    const res = await handleRest(post('/api/tools/stock_get', JSON.stringify({ productNumbers: ['x'] })), deps)
    expect(res?.status).toBe(429)
    expect(res?.headers.get('Retry-After')).toBe('90')
  })

  it('rejects malformed JSON and oversized bodies', async () => {
    const malformed = await handleRest(post('/api/tools/stock_get', '{nope'), deps)
    expect(malformed?.status).toBe(400)
    expect((await bodyOf(malformed)).error.message).toContain('JSON')
    const huge = await handleRest(post('/api/tools/stock_get', 'x'.repeat(70_000)), deps)
    expect(huge?.status).toBe(413)
  })

  it('stops reading a streamed body once it passes the limit', async () => {
    let pulled = 0
    const chunk = new Uint8Array(16 * 1024).fill(32)
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1
        if (pulled > 100) controller.close()
        else controller.enqueue(chunk)
      },
    })
    const request = new Request('https://mcp.example/api/tools/stock_get', {
      method: 'POST',
      headers: AUTH,
      body,
      duplex: 'half',
    } as RequestInit)
    const res = await handleRest(request, deps)
    expect(res?.status).toBe(413)
    expect(pulled).toBeLessThan(10)
  })

  it('requires a bearer token', async () => {
    const res = await handleRest(post('/api/tools/stock_get', '{}', {}), deps)
    expect(res?.status).toBe(401)
    expect(res?.headers.get('WWW-Authenticate')).toBe('Bearer')
    expect((await bodyOf(res)).error.code).toBe('unauthorized')
  })

  it('only accepts POST for tools and GET for the OpenAPI document', async () => {
    const get = await handleRest(new Request('https://mcp.example/api/tools/stock_get', { headers: AUTH }), deps)
    expect(get?.status).toBe(405)
    expect(get?.headers.get('Allow')).toBe('POST')
    const postSpec = await handleRest(post('/api/openapi.json', '{}'), deps)
    expect(postSpec?.status).toBe(405)
    expect(postSpec?.headers.get('Allow')).toBe('GET')
  })

  it('ignores paths it does not own', async () => {
    expect(await handleRest(post('/mcp', '{}'), deps)).toBeUndefined()
    expect(await handleRest(post('/api/tools/Bad-Name', '{}'), deps)).toBeUndefined()
  })

  it('serves the OpenAPI document without authentication', async () => {
    const res = await handleRest(new Request('https://mcp.example/api/openapi.json'), deps)
    expect(res?.status).toBe(200)
    const doc = await bodyOf(res)
    expect(doc.servers).toEqual([{ url: 'https://mcp.example' }])
    expect(Object.keys(doc.paths)).toHaveLength(TOOLS.length)
  })
})

describe('buildOpenApi', () => {
  it('is a valid OpenAPI 3.1 document', async () => {
    const doc = buildOpenApi(TOOLS, 'https://mcp.example')
    await expect(validate(structuredClone(doc) as never)).resolves.toMatchObject({ valid: true })
    expect(doc.openapi).toBe('3.1.0')
  })

  it('tags tools as read or write from their annotations', () => {
    const write = { ...TOOLS[0], annotations: { readOnlyHint: false } }
    const doc = buildOpenApi([TOOLS[0], write]) as { paths: Record<string, { post: { tags: string[] } }> }
    expect(Object.values(doc.paths).map((p) => p.post.tags)).toEqual([['write']])
    const read = buildOpenApi([TOOLS[0]]) as { paths: Record<string, { post: { tags: string[] } }> }
    expect(Object.values(read.paths)[0].post.tags).toEqual(['read'])
  })

  it('derives each request body from the zod schema', () => {
    const doc = buildOpenApi(TOOLS) as {
      servers?: unknown
      paths: Record<string, { post: Record<string, any> }>
    }
    expect(doc.servers).toBeUndefined()
    const op = doc.paths['/api/tools/delivery_expense_quote'].post
    expect(op.operationId).toBe('delivery_expense_quote')
    expect(op['x-mcp-annotations']).toMatchObject({ readOnlyHint: true })
    const schema = op.requestBody.content['application/json'].schema
    expect(schema.$schema).toBeUndefined()
    expect(schema.required).toEqual(['countryCode', 'weightGrams', 'lengthMm', 'widthMm', 'heightMm'])
    expect(schema.properties.countryCode.pattern).toBe('^[A-Z]{2}$')
    const list = doc.paths['/api/tools/order_list'].post.requestBody.content['application/json'].schema
    expect(list.properties.limit.default).toBe(20)
    expect(list.required ?? []).not.toContain('limit')
    const ok = op.responses['200'].content['application/json'].schema
    expect(ok.required).toEqual(['env', 'result'])
    expect(ok.properties.env.enum).toEqual(['sandbox', 'prod'])
  })
})
