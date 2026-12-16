/**
 * Everything a request needs, built from the Worker env: D1, the keyring
 * (derived once per isolate and master key), the mailer, the Steve client
 * factory with the encrypted KV token cache, the D1 budget and order counter.
 */

import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'

import { createD1BudgetTracker, type BudgetTracker } from './budget.js'
import { createKeyring, type Keyring } from './crypto.js'
import { createBrevoMailer, type Mailer } from './email.js'
import { jsonLogger } from './logger.js'
import { createD1OrderCounter, type OrderCounter } from './order-count.js'
import { createClientFactory } from './steve-client.js'
import type { ClientFactory } from './tools/registry.js'

export const DEFAULT_PUBLIC_URL = 'https://steve-mcp.pizzamania.store'

export interface Services {
  env: Env
  db: D1Database
  keyring: Keyring
  mailer: Mailer
  oauth: OAuthHelpers
  /** Origin the server is reached at (links in emails, resource metadata). */
  publicUrl: string
  now: () => number
  createClient: ClientFactory
  budget: BudgetTracker
  orderCount: OrderCounter
}

const keyrings = new Map<string, Promise<Keyring>>()

/** Derive the keyring once per master key; a failed derivation is not cached. */
export function keyringFor(masterKey: string | undefined): Promise<Keyring> {
  const id = masterKey ?? ''
  let keyring = keyrings.get(id)
  if (!keyring) {
    keyring = createKeyring(masterKey)
    keyrings.set(id, keyring)
    keyring.catch(() => keyrings.delete(id))
  }
  return keyring
}

export function publicUrlOf(env: Env): string {
  return (env.PUBLIC_URL || DEFAULT_PUBLIC_URL).replace(/\/+$/, '')
}

export async function servicesFor(env: Env): Promise<Services> {
  const keyring = await keyringFor(env.MASTER_KEY)
  return {
    env,
    db: env.DB,
    keyring,
    mailer: createBrevoMailer({ apiKey: env.BREVO_API_KEY, apiUrl: env.BREVO_API_URL || undefined }),
    oauth: env.OAUTH_PROVIDER,
    publicUrl: publicUrlOf(env),
    now: Date.now,
    createClient: createClientFactory({ tokenCache: { kv: env.TOKEN_CACHE, keyring }, logger: jsonLogger }),
    budget: createD1BudgetTracker(env.DB),
    orderCount: createD1OrderCounter(env.DB),
  }
}
