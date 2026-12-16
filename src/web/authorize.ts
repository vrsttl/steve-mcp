/**
 * /authorize: the consent page for MCP clients (OAuth 2.1 with PKCE).
 *
 * GET validates the request (the provider's parseAuthRequest), shows who is
 * asking, where access goes and what it allows, and binds the form to this
 * browser (beginConsent). POST:
 *   - Cancel: denyConsent, back to the client with access_denied.
 *   - Allow while signed in: completeAuthorization at once.
 *   - Allow with an email: start the sign-in link; the authorization finishes
 *     when the link is used (see signin.ts).
 * The grant's props carry only { tenantId, userId }; no tenant hint ever comes
 * from the client.
 */

import { AuthorizationError, CimdFetchError, type AuthRequest, type ConsentDescription } from '@cloudflare/workers-oauth-provider'

import type { Services } from '../services.js'
import { normalizeEmail, type User } from '../store/tenants.js'
import { escapeHtml, messagePage, page } from './html.js'
import { currentUser, startSignIn } from './signin.js'

export const READ_SCOPE = 'steve:read'
export const WRITE_SCOPE = 'steve:write'
export const OFFLINE_SCOPE = 'offline_access'
export const SCOPES = [READ_SCOPE, WRITE_SCOPE, OFFLINE_SCOPE]

const SCOPE_TEXT: Record<string, string> = {
  [READ_SCOPE]: 'Read orders, deliveries, stock, products and reports in Steve',
  [WRITE_SCOPE]: 'Make changes in Steve (no tool does this yet)',
  [OFFLINE_SCOPE]: 'Stay connected without signing in again',
}

/** What a grant gets: read access always (no tool works without it), plus any other scope we know that was asked for. */
export function grantedScopes(requested: string[]): string[] {
  return [READ_SCOPE, ...SCOPES.filter((scope) => scope !== READ_SCOPE && requested.includes(scope))]
}

function consentPage(details: ConsentDescription, handle: string, user: User | undefined, error?: string): string {
  const name = escapeHtml(details.clientName)
  const origin = details.clientDomain
    ? `Published by <strong>${escapeHtml(details.clientDomain)}</strong>.`
    : 'This app registered itself; its name is not verified.'
  const scopes = grantedScopes(details.scope)
    .map((scope) => `<li>${escapeHtml(SCOPE_TEXT[scope])}</li>`)
    .join('')
  const loopback = details.redirectIsLoopback
    ? '<p class="note"><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting from it.</p>'
    : ''
  const signIn = user
    ? `<p>Signed in as <strong>${escapeHtml(user.email)}</strong>.</p>
<p><button class="primary" name="decision" value="approve">Allow</button>
<button name="decision" value="deny">Cancel</button></p>`
    : `<label for="email">Your email</label>
<input id="email" type="email" name="email" required autocomplete="email">
<p class="note">We email you a sign-in link. Open it on this computer, in this browser: your app finishes signing in here.</p>
<p><button class="primary" name="decision" value="approve">Email me a sign-in link</button>
<button name="decision" value="deny" formnovalidate>Cancel</button></p>`
  return `<h1>Connect ${name} to Steve MCP?</h1>
<p>${origin} Access will be sent to <strong>${escapeHtml(details.redirectHost)}</strong>.</p>
${loopback}
<p>It will be able to:</p><ul>${scopes}</ul>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
<form method="post">
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
${signIn}
</form>`
}

/** Render the consent page for a request, with a fresh browser-bound handle. */
async function renderConsent(s: Services, request: Request, authRequest: AuthRequest, extra?: Headers, error?: string) {
  const details = await s.oauth.describeConsent(authRequest)
  const signedIn = await currentUser(s, request)
  const consent = await s.oauth.beginConsent(authRequest)
  const headers = new Headers(extra)
  for (const [name, value] of consent.headers) headers.append(name, value)
  return page(`Connect ${details.clientName}`, consentPage(details, consent.handle, signedIn?.user, error), {
    status: error ? 400 : 200,
    headers,
  })
}

function redirect(headers: Headers, location: string): Response {
  headers.set('Location', location)
  return new Response(null, { status: 302, headers })
}

async function approve(s: Services, request: Request, form: FormData, handle: string): Promise<Response> {
  const approved = await s.oauth.approveConsent(request, handle)
  const authRequest: AuthRequest = { ...approved.request, scope: grantedScopes(approved.request.scope) }
  const signedIn = await currentUser(s, request)
  if (signedIn) {
    const { redirectTo } = await s.oauth.completeAuthorization({
      request: authRequest,
      userId: signedIn.user.id,
      metadata: { email: signedIn.user.email },
      scope: authRequest.scope,
      props: { tenantId: signedIn.user.tenantId, userId: signedIn.user.id },
    })
    return redirect(approved.headers, redirectTo)
  }
  const email = normalizeEmail(form.get('email'))
  if (!email) {
    // The handle is used up: show the page again with a new one.
    return renderConsent(s, request, approved.request, approved.headers, 'Enter a valid email address.')
  }
  return startSignIn(s, request, email, 'oauth', { authRequest, headers: approved.headers })
}

export async function handleAuthorize(s: Services, request: Request): Promise<Response> {
  try {
    if (request.method === 'GET') {
      return await renderConsent(s, request, await s.oauth.parseAuthRequest(request))
    }
    if (request.method !== 'POST') {
      return messagePage('Not allowed', 'Use the link from your app to connect.', { status: 405, headers: new Headers({ Allow: 'GET, POST' }) })
    }
    const form = await request.formData()
    const handle = String(form.get('handle') ?? '')
    if (form.get('decision') !== 'approve') {
      const denied = await s.oauth.denyConsent(request, handle)
      return new Response(null, { status: 302, headers: denied.headers })
    }
    return await approve(s, request, form, handle)
  } catch (err) {
    if (err instanceof AuthorizationError && err.redirectTo) return Response.redirect(err.redirectTo, 302)
    if (err instanceof AuthorizationError) {
      return messagePage('Could not connect the app', `${err.description} Start connecting again from your app.`, { status: 400 })
    }
    if (err instanceof CimdFetchError) {
      return messagePage('This app could not be verified', 'Its published details could not be loaded. Try again later.', {
        status: 400,
      })
    }
    throw err
  }
}
