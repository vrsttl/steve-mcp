/**
 * Abuse limits for requests that send email or call Steve on someone's
 * behalf. Short bursts use Workers Rate Limiting bindings (per Cloudflare
 * location, approximate, 10 s or 60 s periods only); longer windows are
 * counted in D1 (see store/magic-links.ts). A tripped limit answers 429 with
 * Retry-After and logs the limiter's name, never the email or the IP.
 */

import { messagePage } from './web/html.js'

/** Limiter key for requests that arrive without CF-Connecting-IP: they share one allowance. */
export const UNKNOWN_IP = 'unknown-ip'
/** Period of the Rate Limiting bindings (wrangler.jsonc), in seconds. */
export const BINDING_PERIOD_SECONDS = 60
export const TOO_MANY_ATTEMPTS = 'Too many attempts, try again in a minute.'

/** The client IP Cloudflare saw, or UNKNOWN_IP. */
export function clientIp(request: Request): string {
  return request.headers.get('CF-Connecting-IP')?.trim() || UNKNOWN_IP
}

/** One request against a Rate Limiting binding; false when it is over the limit. */
export async function withinLimit(limiter: RateLimit, key: string): Promise<boolean> {
  return (await limiter.limit({ key })).success
}

/** The 429 page for a tripped limit. `message` is plain text. */
export function rateLimited(limiter: string, message: string, retryAfterSeconds = BINDING_PERIOD_SECONDS, extra?: Headers): Response {
  console.warn(JSON.stringify({ level: 'warn', event: 'rate_limit.exceeded', limiter }))
  const headers = new Headers(extra)
  headers.set('Retry-After', String(retryAfterSeconds))
  return messagePage('Too many attempts', message, { status: 429, headers })
}
