import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

interface RateLimitBinding {
  name: string
  namespace_id: string
  simple: { limit: number; period: number }
}

/** wrangler.jsonc as JSON (its comments are whole lines). */
function wranglerConfig(): { ratelimits?: RateLimitBinding[] } {
  const source = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')
  return JSON.parse(source) as { ratelimits?: RateLimitBinding[] }
}

describe('wrangler.jsonc rate limits', () => {
  it('limits sign-in emails to 10 per 60 seconds per key', () => {
    expect(wranglerConfig().ratelimits).toContainEqual({
      name: 'SIGNIN_IP_LIMITER',
      namespace_id: expect.stringMatching(/^[1-9]\d*$/),
      simple: { limit: 10, period: 60 },
    })
  })

  it('limits credential saves to 5 per 60 seconds per key', () => {
    expect(wranglerConfig().ratelimits).toContainEqual({
      name: 'CREDENTIAL_SAVE_LIMITER',
      namespace_id: expect.stringMatching(/^[1-9]\d*$/),
      simple: { limit: 5, period: 60 },
    })
  })

  it('gives every rate limit binding its own namespace id', () => {
    const ids = (wranglerConfig().ratelimits ?? []).map((binding) => binding.namespace_id)
    expect(ids.length).toBeGreaterThan(0)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
