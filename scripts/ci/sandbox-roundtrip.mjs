#!/usr/bin/env node
// Sandbox round trip for an auto-built tool (.github/workflows/client-bump.yml), run from the
// trusted commit after `pnpm build`:
//
//   STEVE_CLIENT_ID=... STEVE_CLIENT_SECRET=... STEVE_SHOP_CODE=... \
//     node sandbox-roundtrip.mjs <calls.json>
//
// calls.json: [{ "tool": "<name>", "args": { ... }, "confirm": true }]. Each call goes through
// the built steve-mcp bin over MCP stdio with STEVE_ENV=sandbox. A write is previewed and, with
// "confirm": true, confirmed with the preview's confirmation_id. Only "ok" or the error code is
// printed, never data. Any env other than "sandbox" is refused before the server starts.
import { readFileSync } from 'node:fs'
import { pathToFileURL, fileURLToPath } from 'node:url'

export function parseCalls(text) {
  let calls
  try {
    calls = JSON.parse(text)
  } catch {
    calls = undefined
  }
  if (!Array.isArray(calls)) throw new Error('the calls file must be a JSON array')
  if (calls.length === 0) throw new Error('the calls file has no calls')
  calls.forEach((call, i) => {
    const n = i + 1
    if (!call || typeof call.tool !== 'string' || !/^[a-z][a-z0-9_]*$/.test(call.tool)) {
      throw new Error(`call ${n}: tool must be a tool name`)
    }
    const at = `call ${n} (${call.tool})`
    if (!call.args || typeof call.args !== 'object' || Array.isArray(call.args)) throw new Error(`${at}: args must be an object`)
    if ('env' in call.args && call.args.env !== 'sandbox') throw new Error(`${at}: only env "sandbox" is allowed`)
    if ('confirmation_id' in call.args) throw new Error(`${at}: pass no confirmation_id, the runner confirms the preview`)
    if ('confirm' in call && typeof call.confirm !== 'boolean') throw new Error(`${at}: confirm must be true or false`)
  })
  return calls
}

// Only a plain code is printed; anything else could carry response data.
const PLAIN_CODE = /^[A-Z][A-Z_]{1,40}$/
const codeOf = (answer) => {
  const code = answer.body?.error?.code
  if (typeof code !== 'string') return 'UNKNOWN'
  return PLAIN_CODE.test(code) ? code : 'UNRECOGNIZED'
}

export async function runCalls(calls, callTool) {
  const results = []
  for (const call of calls) {
    const isWrite = 'env' in call.args
    const step = isWrite ? 'preview' : 'call'
    const answer = await callTool(call.tool, call.args)
    results.push(answer.isError ? { tool: call.tool, step, ok: false, code: codeOf(answer) } : { tool: call.tool, step, ok: true })
    if (!call.confirm || answer.isError) continue
    const id = answer.body.confirmation_id
    if (typeof id !== 'string') {
      results.push({ tool: call.tool, step: 'confirm', ok: false, code: 'NO_CONFIRMATION_ID' })
      continue
    }
    const confirmed = await callTool(call.tool, { env: 'sandbox', confirmation_id: id })
    results.push(
      confirmed.isError ? { tool: call.tool, step: 'confirm', ok: false, code: codeOf(confirmed) } : { tool: call.tool, step: 'confirm', ok: true },
    )
  }
  return results
}

export function renderResults(results) {
  const ok = results.filter((r) => r.ok).length
  return [
    ...results.map((r) => `${r.tool} ${r.step}: ${r.ok ? 'ok' : `error ${r.code}`}`),
    `sandbox round trip: ${ok} of ${results.length} steps ok`,
  ]
}

/* c8 ignore start */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport, getDefaultEnvironment } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const [callsFile, binArg] = process.argv.slice(2)
  const calls = parseCalls(readFileSync(callsFile, 'utf8'))
  const bin = binArg ?? fileURLToPath(new URL('../../dist/steve-mcp.js', import.meta.url))
  const steveVars = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('STEVE_')))
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bin],
    env: { ...getDefaultEnvironment(), ...steveVars, STEVE_ENV: 'sandbox' },
    stderr: 'ignore',
  })
  const client = new Client({ name: 'steve-mcp-roundtrip', version: '0.0.0' })
  await client.connect(transport)
  try {
    const results = await runCalls(calls, async (name, args) => {
      const result = await client.callTool({ name, arguments: args })
      let body
      try {
        body = JSON.parse(result.content?.[0]?.text ?? '{}')
      } catch {
        body = {}
      }
      return { isError: Boolean(result.isError), body }
    })
    for (const line of renderResults(results)) process.stdout.write(`${line}\n`)
    process.exitCode = results.every((r) => r.ok) ? 0 : 1
  } finally {
    await client.close()
  }
}
/* c8 ignore stop */
