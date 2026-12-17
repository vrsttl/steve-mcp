import { describe, expect, it } from 'vitest'

import { resolveSteveEnv } from '../src/tenant.js'
import { bothEnvTenant, noCredentialTenant, prodOnlyTenant, sandboxOnlyTenant } from './fixtures/tenant.fixture.js'

describe('resolveSteveEnv', () => {
  it('uses the requested environment when it has credentials', () => {
    expect(resolveSteveEnv(bothEnvTenant, 'prod')).toBe('prod')
    expect(resolveSteveEnv(bothEnvTenant, 'sandbox')).toBe('sandbox')
  })

  it('uses the configured default environment when none is requested', () => {
    expect(resolveSteveEnv({ ...bothEnvTenant, defaultEnv: 'prod' })).toBe('prod')
    expect(resolveSteveEnv({ ...bothEnvTenant, defaultEnv: 'sandbox' })).toBe('sandbox')
  })

  it('falls back to the sandbox, then production, without a default', () => {
    expect(resolveSteveEnv(bothEnvTenant)).toBe('sandbox')
    expect(resolveSteveEnv(prodOnlyTenant)).toBe('prod')
    expect(resolveSteveEnv(sandboxOnlyTenant)).toBe('sandbox')
  })

  it('refuses an environment without credentials and names the variables to set', () => {
    expect(() => resolveSteveEnv(sandboxOnlyTenant, 'prod')).toThrow(
      expect.objectContaining({
        code: 'no_credentials',
        message: expect.stringMatching(/no production credentials.*STEVE_PROD_CLIENT_ID.*restart/s),
      }),
    )
    expect(() => resolveSteveEnv(prodOnlyTenant, 'sandbox')).toThrow(
      expect.objectContaining({ code: 'no_credentials', message: expect.stringMatching(/sandbox \(test\).*STEVE_SANDBOX_CLIENT_ID/s) }),
    )
  })

  it('refuses when nothing is configured', () => {
    expect(() => resolveSteveEnv(noCredentialTenant)).toThrow(expect.objectContaining({ code: 'no_credentials' }))
  })
})
