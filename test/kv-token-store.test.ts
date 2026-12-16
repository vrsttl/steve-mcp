import { describe, expect, it } from 'vitest'

import { createKeyring, sha256Hex } from '../src/crypto.js'
import {
  KV_MIN_TTL_SECONDS,
  createKvTokenStore,
  deleteTenantTokens,
  kvTokenKey,
  tenantTokenPrefix,
} from '../src/kv-token-store.js'
import { MASTER_KEY, OTHER_MASTER_KEY, testKeyring } from './helpers/keys.js'
import { MemoryKv } from './helpers/kv.js'

const NOW = 1_800_000_000_000
const TOKEN = { accessToken: 'tok-secret', expiresAt: NOW + 3_600_000 }

const SECRET = 'secret-1'

async function store(kv: MemoryKv, tenantId = 't1', env: 'sandbox' | 'prod' = 'sandbox', masterKey = MASTER_KEY, clientSecret = SECRET) {
  const keyring = masterKey === MASTER_KEY ? await testKeyring() : await createKeyring(masterKey)
  return createKvTokenStore(kv, { tenantId, env, clientSecret }, { key: keyring.tokenKey(tenantId), now: () => NOW })
}

describe('kvTokenKey', () => {
  it('scopes per tenant and env, escapes the tenant id and hashes the client key with the client secret', async () => {
    const key = await kvTokenKey({ tenantId: 'a:b', env: 'prod', clientSecret: 'sec' }, 'prod:cid@https://t')
    expect(key).toBe(`steve-token:a%3Ab:prod:${await sha256Hex('prod:cid@https://t\nsec')}`)
    expect(key).not.toContain('cid')
    expect(key).not.toContain('sec')
    expect(await kvTokenKey({ tenantId: 'a:b', env: 'prod', clientSecret: 'sec-2' }, 'prod:cid@https://t')).not.toBe(key)
    expect(key.startsWith(tenantTokenPrefix('a:b'))).toBe(true)
  })
})

describe('createKvTokenStore', () => {
  it('stores the token encrypted with an absolute expiration and reads it back', async () => {
    const kv = new MemoryKv(() => NOW)
    const s = await store(kv)
    await s.set('k', TOKEN)
    const [[name, entry]] = [...kv.data.entries()]
    expect(name).toBe(await kvTokenKey({ tenantId: 't1', env: 'sandbox', clientSecret: SECRET }, 'k'))
    expect(entry.value).not.toContain('tok-secret')
    expect(entry.expiresAt).toBe(TOKEN.expiresAt)
    expect(await s.get('k')).toEqual(TOKEN)
  })

  it('keeps tenants and envs apart', async () => {
    const kv = new MemoryKv(() => NOW)
    await (await store(kv, 't1')).set('k', TOKEN)
    expect(await (await store(kv, 't2')).get('k')).toBeUndefined()
    expect(await (await store(kv, 't1', 'prod')).get('k')).toBeUndefined()
  })

  it('never reads a token cached for earlier credentials, even one written after the change', async () => {
    const kv = new MemoryKv(() => NOW)
    const before = await store(kv, 't1', 'sandbox', MASTER_KEY, 'old-secret')
    await before.set('k', TOKEN)
    const after = await store(kv, 't1', 'sandbox', MASTER_KEY, 'new-secret')
    expect(await after.get('k')).toBeUndefined()
    // A request that started with the old credentials stores its token late.
    await before.set('k', { accessToken: 'late', expiresAt: TOKEN.expiresAt })
    expect(await after.get('k')).toBeUndefined()
    await after.set('k', { accessToken: 'new', expiresAt: TOKEN.expiresAt })
    expect((await after.get('k'))?.accessToken).toBe('new')
  })

  it("does not open another tenant's value even when it is copied under its own key", async () => {
    const kv = new MemoryKv(() => NOW)
    await (await store(kv, 'tenant-a')).set('k', TOKEN)
    const stolen = kv.data.get(await kvTokenKey({ tenantId: 'tenant-a', env: 'sandbox', clientSecret: SECRET }, 'k'))!.value
    await kv.put(await kvTokenKey({ tenantId: 'tenant-b', env: 'sandbox', clientSecret: SECRET }, 'k'), stolen)
    expect(await (await store(kv, 'tenant-b')).get('k')).toBeUndefined()
  })

  it('treats a value written under another master key as a miss', async () => {
    const kv = new MemoryKv(() => NOW)
    await (await store(kv, 't1', 'sandbox', OTHER_MASTER_KEY)).set('k', TOKEN)
    expect(await (await store(kv)).get('k')).toBeUndefined()
  })

  it('skips a write KV would reject (expiry under the minimum TTL)', async () => {
    const kv = new MemoryKv(() => NOW)
    await (await store(kv)).set('k', { accessToken: 'tok', expiresAt: NOW + (KV_MIN_TTL_SECONDS - 1) * 1000 })
    expect(kv.data.size).toBe(0)
  })

  it('treats a missing or malformed value as a miss', async () => {
    const kv = new MemoryKv(() => NOW)
    const keyring = await testKeyring()
    const s = await store(kv)
    expect(await s.get('absent')).toBeUndefined()
    const kvKey = await kvTokenKey({ tenantId: 't1', env: 'sandbox', clientSecret: SECRET }, 'k')
    const { encryptJson } = await import('../src/crypto.js')
    for (const value of [null, 'str', { accessToken: '', expiresAt: 1 }, { accessToken: 'a' }, { accessToken: 'a', expiresAt: 'x' }]) {
      await kv.put(kvKey, await encryptJson(await keyring.tokenKey('t1'), value, kvKey))
      expect(await s.get('k')).toBeUndefined()
    }
  })

  it('deletes the scoped key', async () => {
    const kv = new MemoryKv(() => NOW)
    const s = await store(kv)
    await s.set('k', TOKEN)
    await s.delete('k')
    expect(kv.data.size).toBe(0)
  })
})

describe('deleteTenantTokens', () => {
  it("removes every token of one tenant across pages and leaves other tenants' alone", async () => {
    const kv = new MemoryKv(() => NOW)
    kv.pageSize = 2
    for (const env of ['sandbox', 'prod'] as const) {
      for (const k of ['a', 'b']) await (await store(kv, 'gone', env)).set(k, TOKEN)
    }
    await (await store(kv, 'gone-too')).set('a', TOKEN)
    await (await store(kv, 'kept')).set('a', TOKEN)
    expect(await deleteTenantTokens(kv, 'gone')).toBe(4)
    expect([...kv.data.keys()].every((k) => !k.startsWith(tenantTokenPrefix('gone')))).toBe(true)
    expect(kv.data.size).toBe(2)
    expect(await deleteTenantTokens(kv, 'nobody')).toBe(0)
  })
})
