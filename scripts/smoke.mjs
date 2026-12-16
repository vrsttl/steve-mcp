// Manual smoke test against the real Steve sandbox (not run in CI).
// Starts the built bin with your STEVE_* variables, calls three tools and
// prints only whether each call worked and its error code, never the data.
//
//   pnpm build
//   STEVE_CLIENT_ID=... STEVE_CLIENT_SECRET=... STEVE_SHOP_CODE=... node scripts/smoke.mjs
//
// Uses the sandbox unless STEVE_ENV=prod is set explicitly; prefer the sandbox.

import { fileURLToPath } from 'node:url'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js'

const bin = fileURLToPath(new URL('../dist/steve-mcp.js', import.meta.url))
const steveVars = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('STEVE_')))
// The calls name no env, so pin the default to the sandbox unless prod is asked for explicitly.
if (steveVars.STEVE_ENV?.trim() !== 'prod') steveVars.STEVE_ENV = 'sandbox'
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)

const calls = [
  ['delivery_service_list', {}],
  ['order_list', { orderDateFrom: day(-7), orderDateTo: day(0), limit: 5 }],
  ['api_budget_status', {}],
]

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [bin],
  env: { ...getDefaultEnvironment(), ...steveVars },
  stderr: 'inherit',
})
const client = new Client({ name: 'steve-mcp-smoke', version: '0.0.0' })
await client.connect(transport)
let failed = 0
try {
  console.log(`tools/list: ${(await client.listTools()).tools.length} tools`)
  for (const [name, args] of calls) {
    const result = await client.callTool({ name, arguments: args })
    const text = result.content?.[0]?.text ?? '{}'
    const body = JSON.parse(text)
    if (result.isError) failed += 1
    console.log(`${name}: ${result.isError ? `error ${body.error?.code}` : `ok (env ${body.env})`}`)
  }
} finally {
  await client.close()
}
process.exitCode = failed > 0 ? 1 : 0
