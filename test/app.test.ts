import { describe, expect, it, vi } from 'vitest'

import { providerFor } from '../src/index.js'
import { jsonLogger } from '../src/logger.js'
import { DEFAULT_PUBLIC_URL, keyringFor, publicUrlOf, servicesFor } from '../src/services.js'
import { MASTER_KEY } from './helpers/keys.js'
import { useMsw } from './helpers/steve.js'
import { BASE, createHarness } from './helpers/worker.js'

useMsw()

describe('app routes', () => {
  it('answers health checks without touching D1', async () => {
    const h = createHarness()
    for (const path of ['/', '/health']) {
      const res = await h.fetch(new Request(`${BASE}${path}`))
      expect(await res.json()).toMatchObject({ name: 'steve-mcp', status: 'ok' })
    }
    expect(h.d1.log).toEqual([])
  })

  it('serves the OpenAPI document and 404s other /api paths', async () => {
    const h = createHarness()
    const spec = await h.fetch(new Request(`${BASE}/api/openapi.json`))
    expect(((await spec.json()) as { openapi: string }).openapi).toBe('3.1.0')
    const other = await h.fetch(new Request(`${BASE}/api/nothing`))
    expect(other.status).toBe(404)
  })

  it('refuses REST calls without an API key', async () => {
    const h = createHarness()
    const res = await h.fetch(new Request(`${BASE}/api/tools/api_budget_status`, { method: 'POST' }))
    expect(res.status).toBe(401)
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain('API key from the settings page')
  })
})

describe('providerFor', () => {
  it('builds one provider per public URL', () => {
    const a = createHarness().env
    const b = createHarness({ PUBLIC_URL: 'https://other.example' }).env
    expect(providerFor(a)).toBe(providerFor(a))
    expect(providerFor(b)).not.toBe(providerFor(a))
  })
})

describe('services', () => {
  it('normalises the public URL and falls back to the default', () => {
    expect(publicUrlOf({ PUBLIC_URL: 'https://x.example//' } as unknown as Env)).toBe('https://x.example')
    expect(publicUrlOf({ PUBLIC_URL: '' } as unknown as Env)).toBe(DEFAULT_PUBLIC_URL)
  })

  it('derives the keyring once and does not cache a failure', async () => {
    expect(keyringFor(MASTER_KEY)).toBe(keyringFor(MASTER_KEY))
    const bad = keyringFor('short')
    await expect(bad).rejects.toThrow('MASTER_KEY must be 32 random bytes')
    expect(keyringFor('short')).not.toBe(bad)
    await expect(keyringFor(undefined)).rejects.toThrow()
    await expect(keyringFor('short')).rejects.toThrow()
  })

  it('wires a custom Brevo URL', async () => {
    const env = createHarness({ BREVO_API_URL: 'https://brevo.test/v3' }).env
    const s = await servicesFor(env)
    expect(s.publicUrl).toBe(BASE)
    expect(s.db).toBe(env.DB)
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
