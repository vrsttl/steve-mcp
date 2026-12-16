/**
 * End-to-end through the real Workers runtime (workerd via wrangler): the
 * McpAgent Durable Object, Streamable HTTP at /mcp, the auth gate and the
 * REST routes. No Steve call is made (api_budget_status is local), so no
 * network or credentials are needed.
 *
 * @cloudflare/vitest-pool-workers is not used: its current release (0.23)
 * requires vitest 4, and this repo is on vitest 5.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { unstable_dev, type Unstable_DevWorker } from 'wrangler'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { devEnvFull } from '../fixtures/tenant.fixture.js'

let worker: Unstable_DevWorker
let base: string

beforeAll(async () => {
  worker = await unstable_dev('src/index.ts', {
    config: 'wrangler.jsonc',
    vars: devEnvFull,
    logLevel: 'error',
    experimental: { disableExperimentalWarning: true },
  })
  base = `http://${worker.address}:${worker.port}`
}, 60_000)

afterAll(async () => {
  await worker?.stop()
})

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: 'integration', version: '0.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  })
  await client.connect(transport)
  return client
}

describe('worker in workerd', () => {
  it('serves MCP tools/list and tools/call through the McpAgent Durable Object', async () => {
    const client = await connect(devEnvFull.DEV_API_TOKEN)
    const { tools } = await client.listTools()
    expect(tools).toHaveLength(22)
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true)
    const result = (await client.callTool({ name: 'api_budget_status', arguments: {} })) as {
      content: Array<{ text: string }>
    }
    expect(JSON.parse(result.content[0].text)).toMatchObject({ env: 'sandbox', cap: 14_000, used: 0 })
    await client.close()
  }, 30_000)

  it('rejects MCP without the token', async () => {
    await expect(connect('wrong')).rejects.toThrow()
    const res = await fetch(`${base}/mcp`, { method: 'POST' })
    expect(res.status).toBe(401)
  })

  it('serves REST and OpenAPI', async () => {
    const spec = await fetch(`${base}/api/openapi.json`)
    expect(((await spec.json()) as { openapi: string }).openapi).toBe('3.1.0')
    const res = await fetch(`${base}/api/tools/api_budget_status`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${devEnvFull.DEV_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ env: 'prod' }),
    })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { result: { env: string } }).result.env).toBe('prod')
  })
})
