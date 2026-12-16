import type { Tenant } from '../../src/tenant.js'

export const sandboxCredentials = { clientId: 'sb-client', clientSecret: 'sb-secret', shopCode: 'SBSHOP' }
export const prodCredentials = { clientId: 'prod-client', clientSecret: 'prod-secret', shopCode: 'PRODSHOP' }

export const bothEnvTenant: Tenant = {
  tenantId: 'tenant-both',
  credentials: { sandbox: sandboxCredentials, prod: prodCredentials },
  settings: { ordersPer14Days: 50 },
}

export const prodOnlyTenant: Tenant = {
  tenantId: 'tenant-prod',
  credentials: { prod: prodCredentials },
  settings: { ordersPer14Days: 0 },
}

export const sandboxOnlyTenant: Tenant = {
  tenantId: 'tenant-sandbox',
  credentials: { sandbox: sandboxCredentials },
  settings: { ordersPer14Days: 0 },
}

export const noCredentialTenant: Tenant = {
  tenantId: 'tenant-empty',
  credentials: {},
  settings: { ordersPer14Days: 0 },
}

/** Worker env for the dev tenant resolver, sandbox and prod both set. */
export const devEnvFull = {
  DEV_API_TOKEN: 'dev-token-0123456789',
  DEV_TENANT_ID: 'acme',
  DEV_TENANT_ORDERS_PER_14_DAYS: '40',
  STEVE_SANDBOX_CLIENT_ID: 'sb-client',
  STEVE_SANDBOX_CLIENT_SECRET: 'sb-secret',
  STEVE_SANDBOX_SHOP_CODE: 'SBSHOP',
  STEVE_PROD_CLIENT_ID: 'prod-client',
  STEVE_PROD_CLIENT_SECRET: 'prod-secret',
  STEVE_PROD_SHOP_CODE: 'PRODSHOP',
}

/** Worker env with only the token set: default tenant id, no credentials. */
export const devEnvTokenOnly = {
  DEV_API_TOKEN: 'dev-token-0123456789',
  DEV_TENANT_ID: '',
  DEV_TENANT_ORDERS_PER_14_DAYS: '',
  STEVE_SANDBOX_CLIENT_ID: 'sb-client',
  STEVE_SANDBOX_CLIENT_SECRET: '',
  STEVE_SANDBOX_SHOP_CODE: 'SBSHOP',
  STEVE_PROD_CLIENT_ID: '',
  STEVE_PROD_CLIENT_SECRET: '',
  STEVE_PROD_SHOP_CODE: '',
}
