import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { parseConfig } from '../src/config.js'
import { buildDeps, main } from '../src/main.js'
import { createServer } from '../src/server.js'
import { TOOLS } from '../src/tools/registry.js'
import { SERVER_NAME, SERVER_VERSION } from '../src/version.js'
import { SECRET, dualPrefixedEnv, singleSandboxEnv } from './fixtures/config.fixture.js'
import { json, steveGet, useMsw } from './helpers/steve.js'

useMsw()

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

afterEach(() => vi.restoreAllMocks())

async function connect(env: Record<string, string> = singleSandboxEnv) {
  const server = createServer(buildDeps(parseConfig(env)))
  const client = new Client({ name: 'test-client', version: '0.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  return client
}

function payload(result: unknown): Record<string, unknown> {
  const [first] = (result as { content: Array<{ type: string; text: string }> }).content
  return JSON.parse(first.text)
}

describe('createServer', () => {
  it('names itself and lists every registry tool', async () => {
    const client = await connect()
    expect(client.getServerVersion()).toMatchObject({ name: SERVER_NAME, version: SERVER_VERSION })
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name))
  })

  it('describes env as defaulting to STEVE_ENV', async () => {
    const client = await connect()
    const stock = (await client.listTools()).tools.find((t) => t.name === 'stock_get')!
    const env = (stock.inputSchema.properties as Record<string, { description: string }>).env
    expect(env.description).toContain('STEVE_ENV')
  })

  it('runs tools with the configured credentials and default environment', async () => {
    steveGet('/delivery-service', () => json({ data: [{ code: 'post', name: 'Post' }] }), 'prod')
    const client = await connect({ ...dualPrefixedEnv, STEVE_ENV: 'prod' })
    const result = await client.callTool({ name: 'delivery_service_list', arguments: {} })
    expect(result.isError).toBeFalsy()
    expect(payload(result)).toMatchObject({ env: 'prod' })
  })

  it('refuses an environment that has no credentials, with the variables to set', async () => {
    const client = await connect()
    const result = await client.callTool({ name: 'delivery_service_list', arguments: { env: 'prod' } })
    expect(result.isError).toBe(true)
    expect(payload(result)).toEqual({
      error: { code: 'no_credentials', message: expect.stringContaining('STEVE_PROD_CLIENT_SECRET') },
    })
  })

  it('shares one budget across calls and counts this session only', async () => {
    steveGet('/delivery-service', () => json({ data: [] }))
    steveGet('/order', () => json({ pagination: { totalCount: 3 }, data: [] }))
    const client = await connect()
    await client.callTool({ name: 'delivery_service_list', arguments: {} })
    const budget = payload(await client.callTool({ name: 'api_budget_status', arguments: {} }))
    expect(budget).toMatchObject({ scope: 'session', ordersSource: 'steve', ordersPer14Days: 3, cap: 10_300 })
    expect(budget.byEndpoint).toMatchObject({ 'GET /delivery-service': 1 })
  })

  it('says the session count covers only the last 14 days, in the note and the tool description', async () => {
    steveGet('/order', () => json({ pagination: { totalCount: 0 }, data: [] }))
    const client = await connect()
    const budget = payload(await client.callTool({ name: 'api_budget_status', arguments: {} }))
    expect(budget.note).toContain('within the last 14 days')
    const { tools } = await client.listTools()
    expect(tools.find((t) => t.name === 'api_budget_status')?.description).toContain('within the last 14 days')
  })
})

describe('main', () => {
  function io(env: Record<string, string>, nodeVersion = '22.13.0') {
    const lines: string[] = []
    const serve = vi.fn(() => ({ close: async () => undefined }))
    return { lines, serve, io: { env, nodeVersion, stderr: (line: string) => lines.push(line), serve } }
  }

  it('serves stdio from a server factory and prints a startup line without secrets', async () => {
    const run = io(singleSandboxEnv)
    expect(main(run.io)).toBe(0)
    expect(run.serve).toHaveBeenCalledOnce()
    expect(run.lines).toEqual(['steve-mcp: sandbox (shop SBSHOP); default sandbox'])
    expect(run.lines.join('\n')).not.toContain(SECRET)
    const factory = run.serve.mock.calls[0] as unknown as [() => unknown]
    expect(factory[0]()).toBeDefined()
  })

  it('prints the version for --version and serves nothing, even without configuration', () => {
    const lines: string[] = []
    const serve = vi.fn()
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    expect(main({ env: {}, nodeVersion: '22.13.0', stderr: (l) => lines.push(l), serve, argv: ['--version'] })).toBe(0)
    expect(write).toHaveBeenCalledWith(`${SERVER_VERSION}\n`)
    expect(serve).not.toHaveBeenCalled()
    expect(lines).toEqual([])
  })

  it('reports the package version', () => {
    expect(SERVER_VERSION).toBe(pkg.version)
  })

  it('fails fast with a readable message when nothing is configured', () => {
    const run = io({})
    expect(main(run.io)).toBe(1)
    expect(run.serve).not.toHaveBeenCalled()
    expect(run.lines).toEqual([expect.stringMatching(/^steve-mcp: No Steve credentials are configured\./)])
  })

  it('refuses Node versions older than 22', () => {
    const run = io(singleSandboxEnv, '20.19.0')
    expect(main(run.io)).toBe(1)
    expect(run.serve).not.toHaveBeenCalled()
    expect(run.lines).toEqual(['steve-mcp: needs Node.js 22 or newer (this is 20.19.0).'])
  })

  it('lets unexpected errors through', () => {
    const run = io(singleSandboxEnv)
    run.serve.mockImplementation(() => {
      throw new TypeError('boom')
    })
    expect(() => main(run.io)).toThrow('boom')
  })
})

describe('buildDeps', () => {
  it('logs confirmed writes to STEVE_MCP_AUDIT_LOG and keeps one confirmation store', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'steve-mcp-deps-'))
    try {
      const path = join(dir, 'audit.jsonl')
      const deps = buildDeps(parseConfig({ ...singleSandboxEnv, STEVE_MCP_AUDIT_LOG: path }))
      await deps.writeAudit!({
        ts: '2026-12-17T10:00:00.000Z',
        env: 'sandbox',
        tool: 't',
        target: 'p-1',
        confirmationId: 'a'.repeat(64),
        outcome: 'ok',
      })
      expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ tool: 't', outcome: 'ok' })
      const saved = deps.confirmations!.save({ tool: 't', env: 'sandbox', target: 'p-1', payload: {}, context: {} })
      expect(deps.confirmations!.take(saved.id, 't', 'sandbox').id).toBe(saved.id)
      // Order locks live next to the audit log.
      const release = await deps.locks!.acquire('order:sandbox:SBSHOP:A-1')
      expect(readdirSync(join(dir, 'locks'))).toHaveLength(1)
      await release!()
      expect(readdirSync(join(dir, 'locks'))).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
