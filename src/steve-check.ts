/**
 * Check Steve credentials before they are saved: fetch a token, then
 * `GET /shop` filtered by the shop code. Nothing is stored here; a failure
 * comes back as a plain message for the settings page.
 */

import { SteveAuthError, createMemoryTokenStore, createSteveClient, type SteveEnv } from '@vrsttl/steve-api-client'

import { toToolError } from './errors.js'
import type { SteveCredentials } from './tenant.js'
import type { ReadClient } from './tools/define.js'

const ENV_LABEL: Record<SteveEnv, string> = { sandbox: 'sandbox (test)', prod: 'production' }

export type CredentialCheck = { ok: true; counts: Record<string, number> } | { ok: false; message: string; counts: Record<string, number> }

export async function checkSteveCredentials(env: SteveEnv, credentials: SteveCredentials): Promise<CredentialCheck> {
  const client = createSteveClient({
    env,
    clientId: credentials.clientId,
    clientSecret: credentials.clientSecret,
    shopCode: credentials.shopCode,
    // A throwaway cache: an unverified token must not land in the shared KV cache.
    tokenStore: createMemoryTokenStore(),
    maxAttempts: 1,
  }) as ReadClient
  try {
    const { data } = await client.api.GET('/shop', { params: { query: { 'filter[shopCode]': credentials.shopCode } } })
    const known = (data?.data ?? []).some((shop) => shop.shopCode === credentials.shopCode)
    if (known) return { ok: true, counts: client.requestCounts() }
    return {
      ok: false,
      message: `Steve accepted the client id and secret, but they do not give access to the shop code "${credentials.shopCode}". Check the shop code.`,
      counts: client.requestCounts(),
    }
  } catch (err) {
    const message =
      err instanceof SteveAuthError
        ? `Steve did not accept this client id and secret for ${ENV_LABEL[env]}. Check them, and that they are ${ENV_LABEL[env]} credentials.`
        : toToolError(err).message
    return { ok: false, message, counts: client.requestCounts() }
  }
}
