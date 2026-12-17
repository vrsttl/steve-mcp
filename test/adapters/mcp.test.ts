import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/server'
import { HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { registerTools, toCallToolResult } from '../../src/adapters/mcp.js'
import { createBudgetTracker } from '../../src/budget.js'
import { ToolError } from '../../src/errors.js'
import { createClientFactory } from '../../src/steve-client.js'
import { TOOLS, type ToolDeps } from '../../src/tools/registry.js'
import { sandboxOnlyTenant } from '../fixtures/tenant.fixture.js'
import { json, steveGet, useMsw } from '../helpers/steve.js'

useMsw()

const deps: ToolDeps = {
  tenant: sandboxOnlyTenant,
  createClient: createClientFactory({ maxAttempts: 1 }),
  budget: createBudgetTracker(),
}

async function connect(getDeps: () => Promise<ToolDeps> = async () => deps) {
  const server = new McpServer({ name: 'test', version: '0.0.0' })
  registerTools(server, getDeps)
  const client = new Client({ name: 'test-client', version: '0.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  return client
}

function textOf(result: { content: unknown }): string {
  const [first] = result.content as Array<{ type: string; text: string }>
  return first.text
}

describe('MCP adapter', () => {
  it('lists every registry tool with schema, title and read-only annotations', async () => {
    const client = await connect()
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name))
    const stock = tools.find((t) => t.name === 'stock_get')!
    expect(stock.title).toBe('Stock levels')
    expect(stock.annotations).toMatchObject({ title: 'Stock levels', readOnlyHint: true, destructiveHint: false })
    expect(stock.inputSchema).toMatchObject({
      type: 'object',
      properties: { productNumbers: { type: 'array' }, env: { enum: ['sandbox', 'prod'] } },
      required: ['productNumbers'],
    })
  })

  it('calls a tool and returns its answer as JSON text', async () => {
    steveGet('/stock', () => json({ data: [{ productNumber: 'x', available: 2 }] }))
    const client = await connect()
    const result = await client.callTool({ name: 'stock_get', arguments: { productNumbers: ['x'] } })
    expect(result.isError).toBeFalsy()
    expect(JSON.parse(textOf(result as { content: unknown }))).toEqual({
      env: 'sandbox',
      count: 1,
      stock: [{ productNumber: 'x', available: 2 }],
    })
  })

  it('returns tool errors as isError with the code and message', async () => {
    steveGet('/stock', () => json({}, 503))
    const client = await connect()
    const result = await client.callTool({ name: 'stock_get', arguments: { productNumbers: ['x'] } })
    expect(result.isError).toBe(true)
    expect(JSON.parse(textOf(result as { content: unknown }))).toEqual({
      error: { code: 'steve_unavailable', message: expect.any(String) },
    })
  })

  it('returns a document as an embedded resource', async () => {
    steveGet('/delivery/:deliveryNumber/document/:documentCode', () => new HttpResponse(new TextEncoder().encode('%PDF')))
    const client = await connect()
    const result = (await client.callTool({ name: 'delivery_document', arguments: { deliveryNumber: 'D 1' } })) as {
      content: Array<Record<string, unknown>>
    }
    expect(JSON.parse(result.content[0].text as string)).toEqual({
      env: 'sandbox',
      deliveryNumber: 'D 1',
      documentCode: 'deliverySlipNote',
      file: { name: 'D 1-delivery-slip.pdf', mimeType: 'application/pdf', sizeBytes: 4 },
    })
    expect(result.content[1]).toEqual({
      type: 'resource',
      resource: { uri: 'steve-document:///D%201-delivery-slip.pdf', mimeType: 'application/pdf', blob: btoa('%PDF') },
    })
  })

  it('turns a failure to load the dependencies into a tool error', async () => {
    const client = await connect(async () => {
      throw new ToolError('no_credentials', 'Set the variables.')
    })
    const result = await client.callTool({ name: 'api_budget_status', arguments: {} })
    expect(result.isError).toBe(true)
    expect(JSON.parse(textOf(result as { content: unknown }))).toEqual({
      error: { code: 'no_credentials', message: 'Set the variables.' },
    })
  })
})

describe('toCallToolResult', () => {
  it('wraps a plain answer', () => {
    expect(toCallToolResult({ ok: true, env: 'prod', result: { a: 1 } })).toEqual({
      content: [{ type: 'text', text: '{"a":1,"env":"prod"}' }],
    })
  })

  it('keeps the resolved env when the answer has its own env field', () => {
    const plain = toCallToolResult({ ok: true, env: 'prod', result: { env: 'sandbox', a: 1 } })
    expect(JSON.parse((plain.content[0] as { text: string }).text)).toEqual({ env: 'prod', a: 1 })
    const file = { name: 'a.pdf', mimeType: 'application/pdf', base64: 'AA==', sizeBytes: 1 }
    const withFile = toCallToolResult({ ok: true, env: 'prod', result: { env: 'sandbox', file } })
    expect(JSON.parse((withFile.content[0] as { text: string }).text).env).toBe('prod')
  })
})
