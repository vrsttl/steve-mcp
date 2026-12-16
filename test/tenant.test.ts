import { describe, expect, it } from 'vitest'

import {
  DEFAULT_ORDERS_PER_14_DAYS,
  constantTimeEqual,
  createDevTenantLoader,
  createDevTenantResolver,
  devTenantFromEnv,
  resolveSteveEnv,
} from '../src/tenant.js'
import {
  bothEnvTenant,
  devEnvFull,
  devEnvTokenOnly,
  noCredentialTenant,
  prodOnlyTenant,
  sandboxOnlyTenant,
} from './fixtures/tenant.fixture.js'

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

describe('devTenantFromEnv', () => {
  it('builds the tenant from env vars', () => {
    expect(devTenantFromEnv(devEnvFull)).toEqual({
      tenantId: 'acme',
      credentials: {
        sandbox: { clientId: 'sb-client', clientSecret: 'sb-secret', shopCode: 'SBSHOP' },
        prod: { clientId: 'prod-client', clientSecret: 'prod-secret', shopCode: 'PRODSHOP' },
      },
      settings: { ordersPer14Days: 40 },
    })
  })

  it('uses defaults and drops incomplete credentials', () => {
    expect(devTenantFromEnv(devEnvTokenOnly)).toEqual({
      tenantId: 'dev',
      credentials: {},
      settings: { ordersPer14Days: DEFAULT_ORDERS_PER_14_DAYS },
    })
    expect(devTenantFromEnv({})).toEqual({ tenantId: 'dev', credentials: {}, settings: { ordersPer14Days: 0 } })
  })

  it('ignores an order count that is not a non-negative integer', () => {
    for (const raw of ['-1', '2.5', 'many']) {
      expect(devTenantFromEnv({ ...devEnvFull, DEV_TENANT_ORDERS_PER_14_DAYS: raw }).settings.ordersPer14Days).toBe(0)
    }
  })
})

describe('createDevTenantResolver', () => {
  it('returns the dev tenant for the right bearer token', async () => {
    const resolve = createDevTenantResolver(devEnvFull)
    expect((await resolve(request('Bearer dev-token-0123456789')))?.tenantId).toBe('acme')
    expect((await resolve(request('bearer   dev-token-0123456789  ')))?.tenantId).toBe('acme')
  })

  it('rejects a wrong, missing or malformed token', async () => {
    const resolve = createDevTenantResolver(devEnvFull)
    expect(await resolve(request('Bearer nope'))).toBeUndefined()
    expect(await resolve(request())).toBeUndefined()
    expect(await resolve(request('Basic abc'))).toBeUndefined()
    expect(await resolve(request('Bearer '))).toBeUndefined()
  })

  it('rejects everything when no dev token is configured', async () => {
    const resolve = createDevTenantResolver({ ...devEnvFull, DEV_API_TOKEN: '' })
    expect(await resolve(request('Bearer '))).toBeUndefined()
    expect(await resolve(request('Bearer x'))).toBeUndefined()
  })
})

describe('createDevTenantLoader', () => {
  it('loads the dev tenant by id only', async () => {
    const load = createDevTenantLoader(devEnvFull)
    expect((await load('acme'))?.tenantId).toBe('acme')
    expect(await load('someone-else')).toBeUndefined()
  })
})

describe('constantTimeEqual', () => {
  it('compares strings', async () => {
    expect(await constantTimeEqual('abc', 'abc')).toBe(true)
    expect(await constantTimeEqual('abc', 'abd')).toBe(false)
    expect(await constantTimeEqual('abc', 'abcd')).toBe(false)
  })
})
