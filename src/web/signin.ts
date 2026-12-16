/**
 * Email sign-in, safe against mail scanners and other devices:
 *   1. The user enters an email (on /authorize or /login). We store a hashed,
 *      single-use, 15-minute token, set a signed nonce cookie in this browser
 *      and email a link to /auth/magic?token=...
 *   2. GET /auth/magic only shows a "Sign in" button. Scanners that open
 *      links use nothing up.
 *   3. POST /auth/magic checks the nonce cookie against the link and uses the
 *      token up, then signs the user in (session cookie) and either finishes
 *      the MCP client's OAuth authorization or opens /settings.
 * Desktop MCP clients finish sign-in on a localhost port, so the link must be
 * opened on the same computer and browser; the nonce cookie enforces that.
 */

import type { AuthRequest } from '@cloudflare/workers-oauth-provider'

import { sha256Hex } from '../crypto.js'
import { TOO_MANY_ATTEMPTS, clientIp, rateLimited, withinLimit } from '../rate-limit.js'
import type { Services } from '../services.js'
import {
  MAGIC_LINK_EMAIL_WINDOW_MS,
  MAGIC_LINK_MAX_PER_EMAIL_AND_IP,
  MAGIC_LINK_TTL_MS,
  consumeMagicLink,
  createMagicLink,
  deleteMagicLink,
  findMagicLink,
  linksForEmail,
  linksForEmailAndIp,
  type LinkWindow,
  type MagicLink,
  type MagicLinkPurpose,
} from '../store/magic-links.js'
import { getUser, signInUser, type User } from '../store/tenants.js'
import { escapeHtml, messagePage, page } from './html.js'
import { issueSession, readSession, readSigninNonce, signinNonce, type Session } from './session.js'

export const MAGIC_PATH = '/auth/magic'

const SAME_DEVICE =
  'Open the link on this computer and in this browser: your app finishes signing in here. On a phone or another browser it will not work.'

/** The signed-in user of this browser, if the session is valid and the user still exists. */
export async function currentUser(s: Services, request: Request): Promise<{ user: User; session: Session } | undefined> {
  const session = await readSession(s.keyring, request, s.now())
  if (!session) return undefined
  const user = await getUser(s.db, session.userId)
  return user ? { user, session } : undefined
}

/** Seconds until the oldest link of a full window ages out of it. */
function secondsUntilFree(window: LinkWindow, windowMs: number, now: number): number {
  return Math.max(1, Math.ceil(((window.oldest as number) + windowMs - now) / 1000))
}

/** The answer when createMagicLink refused a link: which address limit is full. */
async function addressLimited(s: Services, email: string, ipHash: string, now: number, retry: string, headers: Headers): Promise<Response> {
  // Per address and IP, so a third party cannot lock the owner out from the owner's own connection.
  const fromHere = await linksForEmailAndIp(s.db, email, ipHash, now)
  if (fromHere.count >= MAGIC_LINK_MAX_PER_EMAIL_AND_IP) {
    return rateLimited(
      'SIGNIN_EMAIL_IP',
      `We already sent several sign-in links to this address in the last 15 minutes. Use the newest one, check your spam folder, or try again in 15 minutes.${retry}`,
      secondsUntilFree(fromHere, MAGIC_LINK_TTL_MS, now),
      headers,
    )
  }
  // Otherwise the per-address cap from anywhere, so one inbox cannot be flooded from many IPs.
  const toAddress = await linksForEmail(s.db, email, now)
  return rateLimited(
    'SIGNIN_EMAIL',
    `Too many sign-in links were requested for this address in the last hour. Use the newest one, check your spam folder, or try again later.${retry}`,
    secondsUntilFree(toAddress, MAGIC_LINK_EMAIL_WINDOW_MS, now),
    headers,
  )
}

/** Steps 1: create the link, email it, answer "check your email". */
export async function startSignIn(
  s: Services,
  request: Request,
  email: string,
  purpose: MagicLinkPurpose,
  options: { authRequest?: AuthRequest; headers?: Headers } = {},
): Promise<Response> {
  const headers = new Headers(options.headers)
  const now = s.now()
  // From /authorize the consent form is used up: retrying means starting over in the app.
  const retry = options.authRequest ? ' Start connecting again from your app.' : ''
  // Per client IP, whatever the address: one caller cannot mail many inboxes.
  const ipHash = await s.keyring.hashIp(clientIp(request))
  if (!(await withinLimit(s.env.SIGNIN_IP_LIMITER, ipHash))) {
    return rateLimited('SIGNIN_IP_LIMITER', `${TOO_MANY_ATTEMPTS}${retry}`, undefined, headers)
  }
  const { nonce, cookie } = await signinNonce(s.keyring, request)
  const token = await createMagicLink(
    s.db,
    {
      email,
      purpose,
      nonceHash: await sha256Hex(nonce),
      ipHash,
      authRequest: options.authRequest && JSON.stringify(options.authRequest),
    },
    now,
  )
  if (token === undefined) return addressLimited(s, email, ipHash, now, retry, headers)
  try {
    await s.mailer.sendSignInLink(email, `${s.publicUrl}${MAGIC_PATH}?token=${token}`, purpose)
  } catch {
    await deleteMagicLink(s.db, token)
    return messagePage('Email not sent', `We could not send the sign-in email right now. Try again in a few minutes.${retry}`, {
      status: 502,
      headers,
    })
  }
  headers.append('Set-Cookie', cookie)
  return page(
    'Check your email',
    `<h1>Check your email</h1>
<p>We sent a sign-in link to <strong>${escapeHtml(email)}</strong>. It works once, for 15 minutes.</p>
<p class="note">${escapeHtml(SAME_DEVICE)}</p>
<p>You can close this tab after you open the link.</p>`,
    { headers },
  )
}

type LinkCheck = { ok: true; link: MagicLink } | { ok: false; response: Response }

/** Is this link usable here and now? Uses nothing up. */
async function checkLink(s: Services, request: Request, token: string): Promise<LinkCheck> {
  const link = token ? await findMagicLink(s.db, token) : undefined
  if (!link) {
    return {
      ok: false,
      response: messagePage(
        'This sign-in link is not valid',
        'Check that you opened the whole link from the email, or start signing in again.',
        { status: 400 },
      ),
    }
  }
  if (link.usedAt !== undefined) {
    return {
      ok: false,
      response: messagePage('This sign-in link was already used', 'Each link works once. Start signing in again to get a new one.', {
        status: 410,
      }),
    }
  }
  if (link.expiresAt <= s.now()) {
    return {
      ok: false,
      response: messagePage('This sign-in link has expired', 'Links work for 15 minutes. Start signing in again to get a new one.', {
        status: 410,
      }),
    }
  }
  const nonce = await readSigninNonce(s.keyring, request)
  if (nonce === undefined || (await sha256Hex(nonce)) !== link.nonceHash) {
    return {
      ok: false,
      response: messagePage(
        'Open this link on the device where you started',
        'This link only works on the same computer and in the same browser where you asked for it, because your app finishes signing in there. Open the email on that computer, or start signing in again here.',
        { status: 409 },
      ),
    }
  }
  return { ok: true, link }
}

/** Step 2: GET shows a button and nothing else. */
export async function showMagicLink(s: Services, request: Request): Promise<Response> {
  const token = new URL(request.url).searchParams.get('token') ?? ''
  const check = await checkLink(s, request, token)
  if (!check.ok) return check.response
  return page(
    'Sign in',
    `<h1>Sign in to Steve MCP</h1>
<p>Signing in as <strong>${escapeHtml(check.link.email)}</strong>.</p>
<form method="post" action="${MAGIC_PATH}">
<input type="hidden" name="token" value="${escapeHtml(token)}">
<p><button class="primary" type="submit">Sign in</button></p>
</form>
<p class="note">This link must be opened on the same computer and in the same browser where you started signing in. It works once.</p>`,
  )
}

/** Step 3: POST uses the link up and signs in. */
export async function finishMagicLink(s: Services, request: Request): Promise<Response> {
  const form = await request.formData()
  const token = String(form.get('token') ?? '')
  const check = await checkLink(s, request, token)
  if (!check.ok) return check.response
  const { link } = check
  const now = s.now()
  if (!(await consumeMagicLink(s.db, link.tokenHash, now))) {
    return messagePage('This sign-in link was already used', 'Each link works once. Start signing in again to get a new one.', {
      status: 410,
    })
  }
  const user = await signInUser(s.db, link.email, now)
  const headers = new Headers({ 'Set-Cookie': await issueSession(s.keyring, user.id, now) })
  if (link.purpose === 'settings') {
    headers.set('Location', '/settings')
    return new Response(null, { status: 303, headers })
  }
  // An oauth link always carries the approved request (startSignIn stores it).
  const authRequest = JSON.parse(link.authRequest as string) as AuthRequest
  let completed: { redirectTo: string }
  try {
    completed = await s.oauth.completeAuthorization({
      request: authRequest,
      userId: user.id,
      metadata: { email: user.email },
      scope: authRequest.scope,
      props: { tenantId: user.tenantId, userId: user.id },
    })
  } catch {
    return messagePage(
      'Could not finish connecting your app',
      'You are signed in, but the app could not be connected. Start connecting again from your app.',
      { status: 400, headers },
    )
  }
  headers.set('Location', completed.redirectTo)
  return new Response(null, { status: 302, headers })
}
