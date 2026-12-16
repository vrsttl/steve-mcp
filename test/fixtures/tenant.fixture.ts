import type { Tenant } from '../../src/tenant.js'

export const sandboxCredentials = { clientId: 'sb-client', clientSecret: 'sb-secret', shopCode: 'SBSHOP' }
export const prodCredentials = { clientId: 'prod-client', clientSecret: 'prod-secret', shopCode: 'PRODSHOP' }

export const bothEnvTenant: Tenant = {
  tenantId: 'tenant-both',
  credentials: { sandbox: sandboxCredentials, prod: prodCredentials },
  settings: { ordersOverride: 50 },
}

export const prodOnlyTenant: Tenant = {
  tenantId: 'tenant-prod',
  credentials: { prod: prodCredentials },
  settings: {},
}

export const sandboxOnlyTenant: Tenant = {
  tenantId: 'tenant-sandbox',
  credentials: { sandbox: sandboxCredentials },
  settings: {},
}

export const noCredentialTenant: Tenant = {
  tenantId: 'tenant-empty',
  credentials: {},
  settings: {},
}
