/**
 * End to end over stdio: builds the bin, spawns it like an MCP client app
 * would, and talks MCP to it. MSW cannot reach a child process, so a local
 * HTTP server stands in for Steve via the test-only STEVE_MCP_TEST_API_URL.
 */

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { TOOLS } from '../../src/tools/registry.js'
import { SECRET, singleSandboxEnv } from '../fixtures/config.fixture.js'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'steve-mcp-e2e-'))
const bin = join(dir, 'steve-mcp.js')
const seen: Array<{ method: string; path: string; auth?: string }> = []
let steve: Server
let origin: string

function respond(req: IncomingMessage): { status: number; body: unknown } {
  const path = new URL(req.url ?? '/', 'http://x').pathname
  if (req.method === 'POST' && path === '/oauth/token') {
    return { status: 200, body: { access_token: 'e2e-token', token_type: 'Bearer', expires_in: 3600 } }
  }
  if (req.method === 'GET' && path === '/v2/delivery-service') {
    return { status: 200, body: { data: [{ code: 'dachser', name: 'DACHSER' }] } }
  }
  return { status: 404, body: { errors: [{ code: 'not_found', message: 'nope' }] } }
}

beforeAll(async () => {
  execFileSync(process.execPath, [join(ROOT, 'scripts/build.mjs'), bin], { stdio: 'pipe' })
  steve = createServer((req, res) => {
    seen.push({ method: req.method ?? '', path: req.url ?? '', auth: req.headers.authorization })
    const { status, body } = respond(req)
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
  await new Promise<void>((resolve) => steve.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(steve.address() as AddressInfo).port}`
}, 60_000)

afterAll(async () => {
  if (steve) await new Promise((resolve) => steve.close(resolve))
  rmSync(dir, { recursive: true, force: true })
})

describe('steve-mcp over stdio', () => {
  it('initializes, lists the tools and calls one against Steve', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [bin],
      env: { PATH: process.env.PATH ?? '', ...singleSandboxEnv, STEVE_MCP_TEST_API_URL: origin },
      stderr: 'pipe',
    })
    let stderr = ''
    transport.stderr?.on('data', (chunk) => (stderr += String(chunk)))
    const client = new Client({ name: 'e2e', version: '0.0.0' })
    await client.connect(transport)
    try {
      expect(client.getServerVersion()?.name).toBe('steve-mcp')
      const { tools } = await client.listTools()
      expect(tools.map((t) => t.name)).toEqual(TOOLS.map((t) => t.name))
      const result = await client.callTool({ name: 'delivery_service_list', arguments: {} })
      expect(result.isError).toBeFalsy()
      const [first] = result.content as Array<{ text: string }>
      expect(JSON.parse(first.text)).toMatchObject({ env: 'sandbox' })
      expect(first.text).toContain('DACHSER')
      expect(seen.map((r) => `${r.method} ${r.path.split('?')[0]}`)).toEqual(['POST /oauth/token', 'GET /v2/delivery-service'])
      expect(seen[1].auth).toBe('Bearer e2e-token')
    } finally {
      await client.close()
    }
    expect(stderr).toContain('steve-mcp: sandbox (shop SBSHOP); default sandbox')
    expect(stderr).not.toContain(SECRET)
  }, 30_000)

  it('exits 1 with a readable message on stderr and nothing on stdout when unconfigured', () => {
    const run = spawnSync(process.execPath, [bin], { env: { PATH: process.env.PATH ?? '' }, input: '', encoding: 'utf8' })
    expect(run.status).toBe(1)
    expect(run.stdout).toBe('')
    expect(run.stderr).toMatch(/^steve-mcp: No Steve credentials are configured\./)
  })
})
