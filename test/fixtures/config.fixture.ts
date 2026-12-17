/** Environment variable sets for config parsing. The secrets are markers the tests look for in errors. */

export const SECRET = 'top-secret-value'
export const PROD_SECRET = 'prod-secret-value'

export const singleSandboxEnv = {
  STEVE_CLIENT_ID: 'sb-client',
  STEVE_CLIENT_SECRET: SECRET,
  STEVE_SHOP_CODE: 'SBSHOP',
}

export const singleProdEnv = {
  STEVE_ENV: 'prod',
  STEVE_CLIENT_ID: 'prod-client',
  STEVE_CLIENT_SECRET: PROD_SECRET,
  STEVE_SHOP_CODE: 'PRODSHOP',
}

export const dualPrefixedEnv = {
  STEVE_SANDBOX_CLIENT_ID: 'sb-client',
  STEVE_SANDBOX_CLIENT_SECRET: SECRET,
  STEVE_SANDBOX_SHOP_CODE: 'SBSHOP',
  STEVE_PROD_CLIENT_ID: 'prod-client',
  STEVE_PROD_CLIENT_SECRET: PROD_SECRET,
  STEVE_PROD_SHOP_CODE: 'PRODSHOP',
}

/** Unprefixed set for the sandbox (STEVE_ENV unset) plus a prefixed production set. */
export const mixedEnv = {
  ...singleSandboxEnv,
  STEVE_PROD_CLIENT_ID: 'prod-client',
  STEVE_PROD_CLIENT_SECRET: PROD_SECRET,
  STEVE_PROD_SHOP_CODE: 'PRODSHOP',
}

/** What an MCP Bundle passes for optional fields the user left empty. */
export const bundleWithEmptyProdEnv = {
  ...singleSandboxEnv,
  STEVE_PROD_CLIENT_ID: '',
  STEVE_PROD_CLIENT_SECRET: '  ',
  STEVE_PROD_SHOP_CODE: '',
  STEVE_ORDERS_PER_14D: '',
}
