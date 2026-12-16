import { describe, expect, it } from 'vitest'

import { sha256Hex } from '../../src/crypto.js'
import {
  MAGIC_LINK_EMAIL_WINDOW_MS,
  MAGIC_LINK_MAX_PER_EMAIL,
  MAGIC_LINK_MAX_PER_EMAIL_AND_IP,
  MAGIC_LINK_TTL_MS,
  consumeMagicLink,
  createMagicLink,
  findMagicLink,
  linksForEmail,
  linksForEmailAndIp,
} from '../../src/store/magic-links.js'
import { SqliteD1 } from '../helpers/d1.js'

const T0 = 1_800_000_000_000
/** A link that is expected to be admitted. */
const create = async (...args: Parameters<typeof createMagicLink>) => (await createMagicLink(...args)) as string

describe('magic links', () => {
  it('stores only the hash of the token, with a 15 minute expiry', async () => {
    const d1 = new SqliteD1()
    const token = await create(d1.asD1(), { email: 'a@example.com', purpose: 'settings', nonceHash: 'nh', ipHash: 'ip-a' }, T0)
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const [row] = d1.rows('magic_link_tokens')
    expect(row).toEqual({
      token_hash: await sha256Hex(token),
      email: 'a@example.com',
      purpose: 'settings',
      nonce_hash: 'nh',
      ip_hash: 'ip-a',
      auth_request: null,
      created_at: T0,
      expires_at: T0 + MAGIC_LINK_TTL_MS,
      used_at: null,
    })
    expect(JSON.stringify(d1.rows('magic_link_tokens'))).not.toContain(token)
  })

  it('finds a link by its token, with the OAuth request when there is one', async () => {
    const d1 = new SqliteD1()
    const token = await create(
      d1.asD1(),
      { email: 'a@example.com', purpose: 'oauth', nonceHash: 'nh', ipHash: 'ip-a', authRequest: '{"clientId":"c"}' },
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
    const token = await create(d1.asD1(), { email: 'a@example.com', purpose: 'settings', nonceHash: 'nh', ipHash: 'ip-a' }, T0)
    const hash = await sha256Hex(token)
    expect(await consumeMagicLink(d1.asD1(), hash, T0 + 1000)).toBe(true)
    expect(await consumeMagicLink(d1.asD1(), hash, T0 + 2000)).toBe(false)
    expect((await findMagicLink(d1.asD1(), token))?.usedAt).toBe(T0 + 1000)
  })

  it('cannot be consumed once expired, and is cleaned up a day later', async () => {
    const d1 = new SqliteD1()
    const token = await create(d1.asD1(), { email: 'a@example.com', purpose: 'settings', nonceHash: 'nh', ipHash: 'ip-a' }, T0)
    expect(await consumeMagicLink(d1.asD1(), await sha256Hex(token), T0 + MAGIC_LINK_TTL_MS)).toBe(false)
    await createMagicLink(d1.asD1(), { email: 'b@example.com', purpose: 'settings', nonceHash: 'nh', ipHash: 'ip-a' }, T0 + 2 * 24 * 60 * 60 * 1000)
    expect(d1.rows('magic_link_tokens').map((r) => r.email)).toEqual(['b@example.com'])
  })

  it('counts links per email and IP hash over the last 15 minutes, with the oldest one', async () => {
    const d1 = new SqliteD1()
    const link = (email: string, ipHash: string, at: number) =>
      createMagicLink(d1.asD1(), { email, purpose: 'settings', nonceHash: 'nh', ipHash }, at)
    for (const at of [T0 - MAGIC_LINK_TTL_MS, T0 - 5000, T0 - 1000]) await link('a@example.com', 'ip-a', at)
    await link('a@example.com', 'ip-b', T0)
    await link('b@example.com', 'ip-a', T0)
    expect(await linksForEmailAndIp(d1.asD1(), 'a@example.com', 'ip-a', T0)).toEqual({ count: 2, oldest: T0 - 5000 })
    expect(await linksForEmailAndIp(d1.asD1(), 'a@example.com', 'ip-b', T0)).toEqual({ count: 1, oldest: T0 })
    expect(await linksForEmailAndIp(d1.asD1(), 'c@example.com', 'ip-a', T0)).toEqual({ count: 0, oldest: null })
  })

  it('counts links per email from every IP over the last hour, with the oldest one', async () => {
    const d1 = new SqliteD1()
    const link = (email: string, ipHash: string, at: number) =>
      createMagicLink(d1.asD1(), { email, purpose: 'settings', nonceHash: 'nh', ipHash }, at)
    await link('a@example.com', 'ip-a', T0 - MAGIC_LINK_EMAIL_WINDOW_MS)
    await link('a@example.com', 'ip-a', T0 - MAGIC_LINK_EMAIL_WINDOW_MS + 1000)
    await link('a@example.com', 'ip-b', T0 - 1000)
    await link('b@example.com', 'ip-a', T0)
    expect(MAGIC_LINK_EMAIL_WINDOW_MS).toBe(60 * 60 * 1000)
    expect(await linksForEmail(d1.asD1(), 'a@example.com', T0)).toEqual({ count: 2, oldest: T0 - MAGIC_LINK_EMAIL_WINDOW_MS + 1000 })
    expect(await linksForEmail(d1.asD1(), 'c@example.com', T0)).toEqual({ count: 0, oldest: null })
  })

  it('refuses a link, without storing it, once the address and IP window is full', async () => {
    const d1 = new SqliteD1()
    const link = (ipHash: string) => createMagicLink(d1.asD1(), { email: 'a@example.com', purpose: 'settings', nonceHash: 'nh', ipHash }, T0)
    for (let i = 0; i < MAGIC_LINK_MAX_PER_EMAIL_AND_IP; i++) expect(await link('ip-a')).toBeTypeOf('string')
    expect(await link('ip-a')).toBeUndefined()
    expect(d1.rows('magic_link_tokens')).toHaveLength(MAGIC_LINK_MAX_PER_EMAIL_AND_IP)
    expect(await link('ip-b')).toBeTypeOf('string')
  })

  it('refuses a link, without storing it, once the address window is full from any IP', async () => {
    const d1 = new SqliteD1()
    const link = (i: number) => createMagicLink(d1.asD1(), { email: 'a@example.com', purpose: 'settings', nonceHash: 'nh', ipHash: `ip-${i}` }, T0)
    for (let i = 0; i < MAGIC_LINK_MAX_PER_EMAIL; i++) expect(await link(i)).toBeTypeOf('string')
    expect(await link(99)).toBeUndefined()
    expect(d1.rows('magic_link_tokens')).toHaveLength(MAGIC_LINK_MAX_PER_EMAIL)
  })

  it('uses the current time by default', async () => {
    const d1 = new SqliteD1()
    const token = await create(d1.asD1(), { email: 'a@example.com', purpose: 'settings', nonceHash: 'nh', ipHash: 'ip-a' })
    expect((await linksForEmail(d1.asD1(), 'a@example.com')).count).toBe(1)
    expect((await linksForEmailAndIp(d1.asD1(), 'a@example.com', 'ip-a')).count).toBe(1)
    expect(await consumeMagicLink(d1.asD1(), await sha256Hex(token))).toBe(true)
  })
})
