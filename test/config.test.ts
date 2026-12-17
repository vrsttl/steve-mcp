import { describe, expect, it } from 'vitest'

import { ConfigError, describeConfig, localTenant, parseConfig } from '../src/config.js'
import {
  PROD_SECRET,
  SECRET,
  bundleWithEmptyProdEnv,
  dualPrefixedEnv,
  mixedEnv,
  singleProdEnv,
  singleSandboxEnv,
} from './fixtures/config.fixture.js'

function configError(env: Record<string, string | undefined>): ConfigError {
  try {
    parseConfig(env)
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError)
    return err as ConfigError
  }
  throw new Error('parseConfig accepted the environment')
}

describe('parseConfig', () => {
  it('reads one sandbox set and defaults to the sandbox', () => {
    expect(parseConfig(singleSandboxEnv)).toEqual({
      defaultEnv: 'sandbox',
      credentials: { sandbox: { clientId: 'sb-client', clientSecret: SECRET, shopCode: 'SBSHOP' } },
    })
  })

  it('reads one production set when STEVE_ENV is prod', () => {
    expect(parseConfig(singleProdEnv)).toEqual({
      defaultEnv: 'prod',
      credentials: { prod: { clientId: 'prod-client', clientSecret: PROD_SECRET, shopCode: 'PRODSHOP' } },
    })
  })

  it('reads both prefixed sets and defaults to the sandbox, or to STEVE_ENV', () => {
    const both = parseConfig(dualPrefixedEnv)
    expect(both.defaultEnv).toBe('sandbox')
    expect(both.credentials.sandbox?.shopCode).toBe('SBSHOP')
    expect(both.credentials.prod?.shopCode).toBe('PRODSHOP')
    expect(parseConfig({ ...dualPrefixedEnv, STEVE_ENV: 'prod' }).defaultEnv).toBe('prod')
  })

  it('combines the unprefixed set with the prefixed set of the other environment', () => {
    const config = parseConfig(mixedEnv)
    expect(config.credentials.sandbox?.clientId).toBe('sb-client')
    expect(config.credentials.prod?.clientId).toBe('prod-client')
  })

  it('defaults to production when only production is set and STEVE_ENV is unset', () => {
    const env = { STEVE_PROD_CLIENT_ID: 'p', STEVE_PROD_CLIENT_SECRET: 's', STEVE_PROD_SHOP_CODE: 'P' }
    expect(parseConfig(env).defaultEnv).toBe('prod')
  })

  it('treats empty and blank values as unset and trims the rest', () => {
    expect(parseConfig(bundleWithEmptyProdEnv).credentials).toEqual({
      sandbox: { clientId: 'sb-client', clientSecret: SECRET, shopCode: 'SBSHOP' },
    })
    expect(parseConfig({ ...singleSandboxEnv, STEVE_SHOP_CODE: '  SBSHOP ', STEVE_ENV: ' ' }).credentials.sandbox?.shopCode).toBe(
      'SBSHOP',
    )
  })

  it('treats an unexpanded bundle placeholder as unset', () => {
    const env = {
      ...singleSandboxEnv,
      STEVE_PROD_CLIENT_ID: '${user_config.prod_client_id}',
      STEVE_PROD_CLIENT_SECRET: '${user_config.prod_client_secret}',
      STEVE_PROD_SHOP_CODE: '${user_config.prod_shop_code}',
      STEVE_ORDERS_PER_14D: '${user_config.orders_per_14d}',
    }
    expect(parseConfig(env)).toEqual(parseConfig(singleSandboxEnv))
  })

  it('reads the order count override', () => {
    expect(parseConfig({ ...singleSandboxEnv, STEVE_ORDERS_PER_14D: '120' }).ordersPer14Days).toBe(120)
    expect(parseConfig({ ...singleSandboxEnv, STEVE_ORDERS_PER_14D: '0' }).ordersPer14Days).toBe(0)
  })

  it('reads an absolute audit log path', () => {
    expect(parseConfig({ ...singleSandboxEnv, STEVE_MCP_AUDIT_LOG: ' /var/log/steve/audit.jsonl ' }).auditLogPath).toBe(
      '/var/log/steve/audit.jsonl',
    )
    expect(parseConfig(singleSandboxEnv)).not.toHaveProperty('auditLogPath')
  })

  it('accepts a loopback test API origin and derives both Steve URLs from it', () => {
    const config = parseConfig({ ...singleSandboxEnv, STEVE_MCP_TEST_API_URL: 'http://127.0.0.1:4010/' })
    expect(config.apiOverride).toEqual({ baseUrl: 'http://127.0.0.1:4010/v2', tokenUrl: 'http://127.0.0.1:4010/oauth/token' })
    expect(parseConfig({ ...singleSandboxEnv, STEVE_MCP_TEST_API_URL: 'http://localhost:9' }).apiOverride?.baseUrl).toBe(
      'http://localhost:9/v2',
    )
  })
})

describe('parseConfig errors', () => {
  it('fails when no environment is configured', () => {
    expect(configError({}).message).toMatch(/No Steve credentials.*STEVE_CLIENT_ID.*STEVE_CLIENT_SECRET.*STEVE_SHOP_CODE/s)
  })

  it('names the missing pieces of a partial set, never the values', () => {
    const error = configError({ STEVE_CLIENT_ID: 'id', STEVE_CLIENT_SECRET: SECRET })
    expect(error.message).toContain('STEVE_SHOP_CODE')
    expect(error.message).not.toContain(SECRET)
    const prefixed = configError({ ...singleSandboxEnv, STEVE_PROD_CLIENT_SECRET: PROD_SECRET })
    expect(prefixed.message).toContain('STEVE_PROD_CLIENT_ID')
    expect(prefixed.message).toContain('STEVE_PROD_SHOP_CODE')
    expect(prefixed.message).not.toContain(PROD_SECRET)
  })

  it('refuses an unprefixed set and a prefixed set for the same environment', () => {
    const error = configError({ ...singleSandboxEnv, STEVE_SANDBOX_CLIENT_ID: 'x' })
    expect(error.message).toMatch(/both STEVE_\* and STEVE_SANDBOX_\*/)
    expect(error.message).not.toContain(SECRET)
  })

  it('refuses an unknown STEVE_ENV without echoing it', () => {
    const error = configError({ ...singleSandboxEnv, STEVE_ENV: SECRET })
    expect(error.message).toMatch(/STEVE_ENV must be "sandbox" or "prod"/)
    expect(error.message).not.toContain(SECRET)
  })

  it('refuses a STEVE_ENV that has no credentials', () => {
    expect(configError({ STEVE_ENV: 'prod' }).message).toMatch(/No Steve credentials/)
    const env = { STEVE_ENV: 'prod', STEVE_SANDBOX_CLIENT_ID: 'a', STEVE_SANDBOX_CLIENT_SECRET: 'b', STEVE_SANDBOX_SHOP_CODE: 'c' }
    expect(configError(env).message).toMatch(/STEVE_ENV is "prod" but no production credentials/)
  })

  it('refuses an order count override that is not a whole number', () => {
    for (const value of ['-1', '1.5', 'many', '9007199254740993', '9'.repeat(400)]) {
      expect(configError({ ...singleSandboxEnv, STEVE_ORDERS_PER_14D: value }).message).toMatch(
        /STEVE_ORDERS_PER_14D must be a whole number/,
      )
    }
  })

  it('refuses a relative audit log path', () => {
    expect(configError({ ...singleSandboxEnv, STEVE_MCP_AUDIT_LOG: 'audit.jsonl' }).message).toBe(
      'STEVE_MCP_AUDIT_LOG must be an absolute file path.',
    )
  })

  it('refuses a test API origin that is not plain http on loopback', () => {
    for (const value of ['https://fulfillment-api.example.com', 'http://10.0.0.1:80', 'not a url', 'ftp://localhost']) {
      expect(configError({ ...singleSandboxEnv, STEVE_MCP_TEST_API_URL: value }).message).toMatch(/STEVE_MCP_TEST_API_URL/)
    }
  })
})

describe('describeConfig', () => {
  it('names environments, shop codes and the default, never client ids or secrets', () => {
    const text = describeConfig(parseConfig({ ...dualPrefixedEnv, STEVE_ORDERS_PER_14D: '7' }))
    expect(text).toBe('steve-mcp: sandbox (shop SBSHOP), prod (shop PRODSHOP); default sandbox; orders per 14 days set to 7')
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain('sb-client')
    expect(describeConfig(parseConfig(singleProdEnv))).toBe('steve-mcp: prod (shop PRODSHOP); default prod')
  })
})

describe('localTenant', () => {
  it('carries the credentials, default environment and order override', () => {
    const config = parseConfig({ ...mixedEnv, STEVE_ORDERS_PER_14D: '3' })
    expect(localTenant(config)).toEqual({
      tenantId: 'local',
      credentials: config.credentials,
      defaultEnv: 'sandbox',
      settings: { ordersOverride: 3 },
    })
    expect(localTenant(parseConfig(singleSandboxEnv)).settings).toEqual({})
  })
})
