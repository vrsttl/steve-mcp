/**
 * The sandbox round-trip runner used before an auto-built tool PR: calls each tool through the
 * built MCP server, previews and confirms writes, and reports only ok / error code, never data.
 * It refuses any call that names an environment other than the sandbox.
 */
import { describe, expect, it, vi } from 'vitest'

import { parseCalls, renderResults, runCalls } from '../scripts/ci/sandbox-roundtrip.mjs'
import { errorAnswer, noChangeAnswer, okAnswer, previewAnswer, readAndWriteCalls } from './fixtures/sandbox-roundtrip.fixture.js'

describe('parseCalls', () => {
  it('reads a list of tool calls', () => {
    expect(parseCalls(readAndWriteCalls).map((c) => c.tool)).toEqual(['order_list', 'product_draft_update', 'inbound_delivery_create'])
  })

  it.each([
    ['[{"tool":"x","args":{"env":"prod"}}]', /call 1 \(x\): only env "sandbox" is allowed/],
    ['[{"tool":"x","args":{"confirmation_id":"a"}}]', /call 1 \(x\): pass no confirmation_id/],
    ['[{"tool":"Bad Name","args":{}}]', /call 1: tool must be a tool name/],
    ['[{"tool":"x","args":[]}]', /call 1 \(x\): args must be an object/],
    ['[{"tool":"x","args":{},"confirm":"yes"}]', /call 1 \(x\): confirm must be true or false/],
    ['[1]', /call 1: tool must be a tool name/],
    ['[]', /no calls/],
    ['{}', /must be a JSON array/],
    ['nope', /must be a JSON array/],
  ])('rejects %s', (text, message) => {
    expect(() => parseCalls(text)).toThrow(message)
  })
})

describe('runCalls', () => {
  it('calls reads once, previews then confirms a write, and keeps no data', async () => {
    const callTool = vi
      .fn()
      .mockResolvedValueOnce(okAnswer)
      .mockResolvedValueOnce(previewAnswer)
      .mockResolvedValueOnce(okAnswer)
      .mockResolvedValueOnce(errorAnswer)
    const results = await runCalls(parseCalls(readAndWriteCalls), callTool)
    expect(callTool.mock.calls[2]).toEqual(['product_draft_update', { env: 'sandbox', confirmation_id: 'c'.repeat(64) }])
    expect(results).toEqual([
      { tool: 'order_list', step: 'call', ok: true },
      { tool: 'product_draft_update', step: 'preview', ok: true },
      { tool: 'product_draft_update', step: 'confirm', ok: true },
      { tool: 'inbound_delivery_create', step: 'preview', ok: false, code: 'STEVE_VALIDATION' },
    ])
    expect(JSON.stringify(results)).not.toContain('secret')
  })

  it('fails a confirm when the preview hands out no confirmation_id', async () => {
    const callTool = vi.fn().mockResolvedValueOnce(noChangeAnswer)
    const results = await runCalls([{ tool: 'w', args: { env: 'sandbox' }, confirm: true }], callTool)
    expect(results).toEqual([
      { tool: 'w', step: 'preview', ok: true },
      { tool: 'w', step: 'confirm', ok: false, code: 'NO_CONFIRMATION_ID' },
    ])
  })

  it('reports a failed confirm with its code', async () => {
    const callTool = vi.fn().mockResolvedValueOnce(previewAnswer).mockResolvedValueOnce(errorAnswer)
    const results = await runCalls([{ tool: 'w', args: { env: 'sandbox' }, confirm: true }], callTool)
    expect(results[1]).toEqual({ tool: 'w', step: 'confirm', ok: false, code: 'STEVE_VALIDATION' })
  })

  it('does not confirm a failed preview, and reports an error without a code', async () => {
    const callTool = vi.fn().mockResolvedValueOnce({ isError: true, body: {} })
    const results = await runCalls([{ tool: 'w', args: { env: 'sandbox' }, confirm: true }], callTool)
    expect(results).toEqual([{ tool: 'w', step: 'preview', ok: false, code: 'UNKNOWN' }])
    expect(callTool).toHaveBeenCalledTimes(1)
  })

  it('never echoes an error code that is not a plain code (it could carry data)', async () => {
    const callTool = vi.fn().mockResolvedValueOnce({ isError: true, body: { error: { code: 'secret-value 123 @someone' } } })
    const results = await runCalls([{ tool: 'r', args: {} }], callTool)
    expect(results).toEqual([{ tool: 'r', step: 'call', ok: false, code: 'UNRECOGNIZED' }])
  })
})

describe('renderResults', () => {
  it('prints one line per step and a total', () => {
    expect(
      renderResults([
        { tool: 'a', step: 'call', ok: true },
        { tool: 'b', step: 'preview', ok: false, code: 'X' },
      ]),
    ).toEqual(['a call: ok', 'b preview: error X', 'sandbox round trip: 1 of 2 steps ok'])
  })
})
