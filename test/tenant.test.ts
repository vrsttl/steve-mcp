import { describe, expect, it } from 'vitest'

import { createApiKey, revokeApiKey } from '../src/store/api-keys.js'
import { saveCredentials, signInUser } from '../src/store/tenants.js'
import {
  bearerToken,
  createApiKeyTenantResolver,
  loadTenantForUser,
  resolveSteveEnv,
} from '../src/tenant.js'
import {
  bothEnvTenant,
  noCredentialTenant,
  prodOnlyTenant,
  sandboxOnlyTenant,
} from './fixtures/tenant.fixture.js'
import { SqliteD1 } from './helpers/d1.js'
import { testKeyring } from './helpers/keys.js'

function request(authorization?: string): Request {
  return new Request('https://mcp.example/mcp', {
    headers: authorization === undefined ? {} : { Authorization: authorization },
  })
}

describe('resolveSteveEnv', () => {
  it('defaults to sandbox when the tenant has sandbox credentials', () => {
    expect(resolveSteveEnv(bothEnvTenant)).toBe('sandbox')
    expect(resolveSteveEnv(sandboxOnlyTenant)).toBe('sandbox')
  })

  it('falls back to prod when there is no sandbox', () => {
    expect(resolveSteveEnv(prodOnlyTenant)).toBe('prod')
  })

  it('honours an explicit env the tenant has', () => {
    expect(resolveSteveEnv(bothEnvTenant, 'prod')).toBe('prod')
  })

  it('rejects an explicit env the tenant lacks', () => {
    expect(() => resolveSteveEnv(prodOnlyTenant, 'sandbox')).toThrow(expect.objectContaining({ code: 'no_credentials' }))
    expect(() => resolveSteveEnv(sandboxOnlyTenant, 'prod')).toThrow(/production/)
  })

  it('rejects a tenant without any credentials', () => {
    expect(() => resolveSteveEnv(noCredentialTenant)).toThrow(expect.objectContaining({ code: 'no_credentials' }))
  })
})

describe('bearerToken', () => {
  it('reads a bearer token case-insensitively and ignores other schemes', () => {
    expect(bearerToken(request('Bearer  abc '))).toBe('abc')
    expect(bearerToken(request('bearer abc'))).toBe('abc')
    expect(bearerToken(request('Basic abc'))).toBeUndefined()
    expect(bearerToken(request('Bearer '))).toBeUndefined()
    expect(bearerToken(request())).toBeUndefined()
  })
})

describe('loadTenantForUser', () => {
  it("loads the user's tenant and refuses a tenant the user does not belong to", async () => {
    const d1 = new SqliteD1()
    const keyring = await testKeyring()
    const a = await signInUser(d1.asD1(), 'a@example.com')
    const b = await signInUser(d1.asD1(), 'b@example.com')
    expect((await loadTenantForUser(d1.asD1(), keyring, a.id, a.tenantId))?.tenantId).toBe(a.tenantId)
    expect(await loadTenantForUser(d1.asD1(), keyring, a.id, b.tenantId)).toBeUndefined()
    expect(await loadTenantForUser(d1.asD1(), keyring, 'usr_gone', a.tenantId)).toBeUndefined()
  })
})

describe('createApiKeyTenantResolver', () => {
  it("maps an API key to its tenant's credentials and nothing else", async () => {
    const d1 = new SqliteD1()
    const keyring = await testKeyring()
    const a = await signInUser(d1.asD1(), 'a@example.com')
    const b = await signInUser(d1.asD1(), 'b@example.com')
    await saveCredentials(d1.asD1(), keyring, a.tenantId, 'prod', { clientId: 'a-id', clientSecret: 'a-s', shopCode: 'A' })
    await saveCredentials(d1.asD1(), keyring, b.tenantId, 'prod', { clientId: 'b-id', clientSecret: 'b-s', shopCode: 'B' })
    const keyA = await createApiKey(d1.asD1(), { tenantId: a.tenantId, userId: a.id }, 'a')
    const keyB = await createApiKey(d1.asD1(), { tenantId: b.tenantId, userId: b.id }, 'b')
    const resolve = createApiKeyTenantResolver(d1.asD1(), keyring)
    expect((await resolve(request(`Bearer ${keyA.key}`)))?.credentials.prod?.clientId).toBe('a-id')
    expect((await resolve(request(`Bearer ${keyB.key}`)))?.credentials.prod?.clientId).toBe('b-id')
    expect(await resolve(request())).toBeUndefined()
    expect(await resolve(request('Bearer smcp_wrong'))).toBeUndefined()
    await revokeApiKey(d1.asD1(), a.tenantId, keyA.id)
    expect(await resolve(request(`Bearer ${keyA.key}`))).toBeUndefined()
  })
})
