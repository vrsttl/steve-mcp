import { describe, expect, it } from 'vitest'

import { KV_MIN_TTL_SECONDS, createKvTokenStore, kvTokenKey, type KvLike } from '../src/kv-token-store.js'

const NOW = 1_800_000_000_000

function fakeKv() {
  const data = new Map<string, string>()
  const puts: Array<{ key: string; value: string; expiration?: number }> = []
  const kv: KvLike = {
    async get(key) {
      const raw = data.get(key)
      return raw === undefined ? null : JSON.parse(raw)
    },
    async put(key, value, options) {
      puts.push({ key, value, expiration: options?.expiration })
      data.set(key, value)
    },
    async delete(key) {
      data.delete(key)
    },
  }
  return { kv, data, puts }
}

describe('kvTokenKey', () => {
  it('scopes the client key per tenant and env, escaping the tenant id', () => {
    expect(kvTokenKey({ tenantId: 'a:b', env: 'prod' }, 'prod:cid@https://t')).toBe(
      'steve-token:a%3Ab:prod:prod:cid@https://t',
    )
  })
})

describe('createKvTokenStore', () => {
  it('round-trips a token with an absolute expiration', async () => {
    const { kv, puts } = fakeKv()
    const store = createKvTokenStore(kv, { tenantId: 't1', env: 'sandbox' }, () => NOW)
    const token = { accessToken: 'tok', expiresAt: NOW + 3_600_000 }
    await store.set('k', token)
    expect(puts).toEqual([
      { key: 'steve-token:t1:sandbox:k', value: JSON.stringify(token), expiration: (NOW + 3_600_000) / 1000 },
    ])
    expect(await store.get('k')).toEqual(token)
  })

  it('keeps tenants and envs apart', async () => {
    const { kv } = fakeKv()
    const a = createKvTokenStore(kv, { tenantId: 't1', env: 'sandbox' }, () => NOW)
    const b = createKvTokenStore(kv, { tenantId: 't2', env: 'sandbox' }, () => NOW)
    const c = createKvTokenStore(kv, { tenantId: 't1', env: 'prod' }, () => NOW)
    await a.set('k', { accessToken: 'tok', expiresAt: NOW + 3_600_000 })
    expect(await b.get('k')).toBeUndefined()
    expect(await c.get('k')).toBeUndefined()
  })

  it('skips a write KV would reject (expiry under the minimum TTL)', async () => {
    const { kv, puts } = fakeKv()
    const store = createKvTokenStore(kv, { tenantId: 't1', env: 'sandbox' }, () => NOW)
    await store.set('k', { accessToken: 'tok', expiresAt: NOW + (KV_MIN_TTL_SECONDS - 1) * 1000 })
    expect(puts).toHaveLength(0)
  })

  it('treats a malformed value as a miss', async () => {
    const { kv, data } = fakeKv()
    const store = createKvTokenStore(kv, { tenantId: 't1', env: 'sandbox' })
    for (const value of [null, 'str', { accessToken: '', expiresAt: 1 }, { accessToken: 'a' }, { accessToken: 'a', expiresAt: Infinity }]) {
      data.set('steve-token:t1:sandbox:k', JSON.stringify(value))
      expect(await store.get('k')).toBeUndefined()
    }
    expect(await store.get('absent')).toBeUndefined()
  })

  it('deletes the scoped key', async () => {
    const { kv, data } = fakeKv()
    const store = createKvTokenStore(kv, { tenantId: 't1', env: 'sandbox' })
    data.set('steve-token:t1:sandbox:k', '{}')
    await store.delete('k')
    expect(data.size).toBe(0)
  })
})
