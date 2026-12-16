import { describe, expect, it } from 'vitest'

import { createClientFactory } from '../src/steve-client.js'
import type { Tenant } from '../src/tenant.js'

const tenant: Tenant = {
  tenantId: 't',
  credentials: { prod: { clientId: 'a', clientSecret: 'b', shopCode: 'S' } },
  settings: {},
}

describe('createClientFactory', () => {
  it('refuses an environment the tenant has no credentials for', () => {
    expect(() => createClientFactory()(tenant, 'sandbox')).toThrow(expect.objectContaining({ code: 'no_credentials' }))
  })
})
