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

  it('sends token and API requests to the override hosts when given', async () => {
    const urls: string[] = []
    const fetch = async (input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : String(input)
      urls.push(url)
      if (url.endsWith('/oauth/token')) return Response.json({ access_token: 'tok', token_type: 'Bearer', expires_in: 3600 })
      return Response.json({ data: [] })
    }
    const factory = createClientFactory({
      fetch,
      maxAttempts: 1,
      apiOverride: { baseUrl: 'http://127.0.0.1:1/v2', tokenUrl: 'http://127.0.0.1:1/oauth/token' },
    })
    const client = factory({ ...tenant, credentials: { prod: { clientId: 'override', clientSecret: 'b', shopCode: 'S' } } }, 'prod')
    await client.api.GET('/delivery-service', {})
    expect(urls).toEqual(['http://127.0.0.1:1/oauth/token', expect.stringMatching(/^http:\/\/127\.0\.0\.1:1\/v2\/delivery-service/)])
  })
})
