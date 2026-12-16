import { describe, expect, it } from 'vitest'

import { sha256Hex } from '../../src/crypto.js'
import {
  MAGIC_LINK_TTL_MS,
  consumeMagicLink,
  createMagicLink,
  findMagicLink,
  recentLinkCount,
} from '../../src/store/magic-links.js'
import { SqliteD1 } from '../helpers/d1.js'

const T0 = 1_800_000_000_000

describe('magic links', () => {
  it('stores only the hash of the token, with a 15 minute expiry', async () => {
    const d1 = new SqliteD1()
    const token = await createMagicLink(d1.asD1(), { email: 'a@example.com', purpose: 'settings', nonceHash: 'nh' }, T0)
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const [row] = d1.rows('magic_link_tokens')
    expect(row).toEqual({
      token_hash: await sha256Hex(token),
      email: 'a@example.com',
      purpose: 'settings',
      nonce_hash: 'nh',
      auth_request: null,
      created_at: T0,
      expires_at: T0 + MAGIC_LINK_TTL_MS,
      used_at: null,
    })
    expect(JSON.stringify(d1.rows('magic_link_tokens'))).not.toContain(token)
  })

  it('finds a link by its token, with the OAuth request when there is one', async () => {
    const d1 = new SqliteD1()
    const token = await createMagicLink(
      d1.asD1(),
      { email: 'a@example.com', purpose: 'oauth', nonceHash: 'nh', authRequest: '{"clientId":"c"}' },
      T0,
    )
    expect(await findMagicLink(d1.asD1(), token)).toEqual({
      tokenHash: await sha256Hex(token),
      email: 'a@example.com',
      purpose: 'oauth',
      nonceHash: 'nh',
      authRequest: '{"clientId":"c"}',
      expiresAt: T0 + MAGIC_LINK_TTL_MS,
    })
    expect(await findMagicLink(d1.asD1(), 'unknown')).toBeUndefined()
  })

  it('is consumed exactly once and shows as used afterwards', async () => {
    const d1 = new SqliteD1()
    const token = await createMagicLink(d1.asD1(), { email: 'a@example.com', purpose: 'settings', nonceHash: 'nh' }, T0)
    const hash = await sha256Hex(token)
    expect(await consumeMagicLink(d1.asD1(), hash, T0 + 1000)).toBe(true)
    expect(await consumeMagicLink(d1.asD1(), hash, T0 + 2000)).toBe(false)
    expect((await findMagicLink(d1.asD1(), token))?.usedAt).toBe(T0 + 1000)
  })

  it('cannot be consumed once expired, and is cleaned up a day later', async () => {
    const d1 = new SqliteD1()
    const token = await createMagicLink(d1.asD1(), { email: 'a@example.com', purpose: 'settings', nonceHash: 'nh' }, T0)
    expect(await consumeMagicLink(d1.asD1(), await sha256Hex(token), T0 + MAGIC_LINK_TTL_MS)).toBe(false)
    await createMagicLink(d1.asD1(), { email: 'b@example.com', purpose: 'settings', nonceHash: 'nh' }, T0 + 2 * 24 * 60 * 60 * 1000)
    expect(d1.rows('magic_link_tokens').map((r) => r.email)).toEqual(['b@example.com'])
  })

  it('counts recent links per email', async () => {
    const d1 = new SqliteD1()
    for (const at of [T0 - MAGIC_LINK_TTL_MS, T0 - 1000, T0]) {
      await createMagicLink(d1.asD1(), { email: 'a@example.com', purpose: 'settings', nonceHash: 'nh' }, at)
    }
    await createMagicLink(d1.asD1(), { email: 'b@example.com', purpose: 'settings', nonceHash: 'nh' }, T0)
    expect(await recentLinkCount(d1.asD1(), 'a@example.com', T0)).toBe(2)
    expect(await recentLinkCount(d1.asD1(), 'c@example.com', T0)).toBe(0)
  })

  it('uses the current time by default', async () => {
    const d1 = new SqliteD1()
    const token = await createMagicLink(d1.asD1(), { email: 'a@example.com', purpose: 'settings', nonceHash: 'nh' })
    expect(await recentLinkCount(d1.asD1(), 'a@example.com')).toBe(1)
    expect(await consumeMagicLink(d1.asD1(), await sha256Hex(token))).toBe(true)
  })
})
