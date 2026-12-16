import { describe, expect, it } from 'vitest'

import { encryptJson } from '../src/crypto.js'
import { kvTokenKey } from '../src/kv-token-store.js'
import { createClientFactory } from '../src/steve-client.js'
import type { Tenant } from '../src/tenant.js'
import { testKeyring } from './helpers/keys.js'
import { MemoryKv } from './helpers/kv.js'

const tenant: Tenant = {
  tenantId: 't',
  credentials: { prod: { clientId: 'a', clientSecret: 'b', shopCode: 'S' } },
  settings: {},
}

describe('createClientFactory', () => {
  it('reads cached Steve tokens from the encrypted KV store of the tenant', async () => {
    const kv = new MemoryKv()
    const keyring = await testKeyring()
    const clientKey = 'prod:a@https://authentication-api.steve.niceshops.com/oauth/token'
    const kvKey = await kvTokenKey({ tenantId: 't', env: 'prod', clientSecret: 'b' }, clientKey)
    const value = await encryptJson(await keyring.tokenKey('t'), { accessToken: 'cached', expiresAt: Date.now() + 3_600_000 }, kvKey)
    await kv.put(kvKey, value)
    const client = createClientFactory({ tokenCache: { kv, keyring } })(tenant, 'prod')
    expect(await client.getAccessToken()).toBe('cached')
  })

  it('ignores a token cached for a previous client secret of the same client id', async () => {
    const kv = new MemoryKv()
    const keyring = await testKeyring()
    const clientKey = 'prod:a@https://authentication-api.steve.niceshops.com/oauth/token'
    const kvKey = await kvTokenKey({ tenantId: 't', env: 'prod', clientSecret: 'old' }, clientKey)
    const value = await encryptJson(await keyring.tokenKey('t'), { accessToken: 'stale', expiresAt: Date.now() + 3_600_000 }, kvKey)
    await kv.put(kvKey, value)
    const fetch = async () => Response.json({ access_token: 'fresh', token_type: 'Bearer', expires_in: 3600 })
    const client = createClientFactory({ tokenCache: { kv, keyring }, fetch })(tenant, 'prod')
    expect(await client.getAccessToken()).toBe('fresh')
  })

  it('refuses an environment the tenant has no credentials for', () => {
    expect(() => createClientFactory()(tenant, 'sandbox')).toThrow(expect.objectContaining({ code: 'no_credentials' }))
  })
})
