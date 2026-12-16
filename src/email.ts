/**
 * Sign-in emails through the Brevo transactional API (POST /v3/smtp/email).
 * Plain, short HTML plus a text part. The link is the only secret in the
 * message and is never logged.
 */

import { escapeHtml } from './web/html.js'
import type { MagicLinkPurpose } from './store/magic-links.js'

export const BREVO_API_URL = 'https://api.brevo.com/v3'
export const SENDER = { email: 'noreply@pizzamania.store', name: 'Pizzamania Steve MCP' } as const
const TIMEOUT_MS = 10_000

export interface Mailer {
  sendSignInLink(to: string, link: string, purpose: MagicLinkPurpose): Promise<void>
}

export interface BrevoMailerOptions {
  apiKey: string | undefined
  /** Override for tests; defaults to the public Brevo API. */
  apiUrl?: string
  fetch?: typeof fetch
}

const PURPOSE_TEXT: Record<MagicLinkPurpose, string> = {
  oauth: 'to finish connecting your AI app to Steve MCP',
  settings: 'to open your Steve MCP settings',
}

export function signInEmail(link: string, purpose: MagicLinkPurpose): { subject: string; html: string; text: string } {
  const why = PURPOSE_TEXT[purpose]
  const subject = 'Your Steve MCP sign-in link'
  const text = [
    'Hi,',
    '',
    `Use this link ${why}. It works once, for 15 minutes:`,
    link,
    '',
    'Open it on the same computer and in the same browser where you started signing in. On another device it will not work.',
    '',
    'If you did not ask for this, you can ignore this email.',
  ].join('\n')
  const html = `<!doctype html><html><body style="font-family:sans-serif;line-height:1.5">
<p>Hi,</p>
<p>Use this link ${escapeHtml(why)}. It works once, for 15 minutes:</p>
<p><a href="${escapeHtml(link)}">Sign in to Steve MCP</a></p>
<p>Open it on the same computer and in the same browser where you started signing in. On another device it will not work.</p>
<p>If you did not ask for this, you can ignore this email.</p>
</body></html>`
  return { subject, html, text }
}

export function createBrevoMailer(options: BrevoMailerOptions): Mailer {
  const doFetch = options.fetch ?? fetch
  return {
    async sendSignInLink(to, link, purpose) {
      if (!options.apiKey) throw new Error('BREVO_API_KEY is not set')
      const { subject, html, text } = signInEmail(link, purpose)
      const response = await doFetch(`${options.apiUrl ?? BREVO_API_URL}/smtp/email`, {
        method: 'POST',
        headers: { 'api-key': options.apiKey, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ sender: SENDER, to: [{ email: to }], subject, htmlContent: html, textContent: text }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      // Only the status: the body could echo the request, link included.
      if (!response.ok) throw new Error(`Brevo did not accept the email (HTTP ${response.status})`)
    },
  }
}
