/**
 * /settings: onboarding and account management behind the session cookie.
 * Steve credentials per environment (checked with Steve before they are
 * saved, stored encrypted), the order-count override, the budget status,
 * REST API keys, a privacy note and account deletion.
 * Every POST needs the session cookie and a CSRF token derived from it.
 */

import type { SteveEnv } from '@vrsttl/steve-api-client'

import { budgetCap } from '../budget.js'
import { deleteTenantTokens } from '../kv-token-store.js'
import { errorKind } from '../logger.js'
import { peekOrderCount, type OrdersEstimate } from '../order-count.js'
import { TOO_MANY_ATTEMPTS, rateLimited, withinLimit } from '../rate-limit.js'
import type { Services } from '../services.js'
import { checkSteveCredentials } from '../steve-check.js'
import { apiKeyName, createApiKey, listApiKeys, revokeApiKey } from '../store/api-keys.js'
import { deleteTenantData, listTenantUsers, loadTenant, normalizeEmail, saveCredentials, setOrdersOverride, type User } from '../store/tenants.js'
import type { SteveCredentials, Tenant } from '../tenant.js'
import { escapeHtml, messagePage, page } from './html.js'
import { SESSION_COOKIE, checkCsrf, clearCookie, csrfToken, type Session } from './session.js'
import { currentUser, startSignIn } from './signin.js'

const ENVS: ReadonlyArray<{ env: SteveEnv; label: string }> = [
  { env: 'sandbox', label: 'Sandbox (test)' },
  { env: 'prod', label: 'Production' },
]
const MAX_FIELD_LENGTH = 200
const MAX_ORDERS = 1_000_000
const DELETE_CONFIRMATION = 'DELETE'

interface Notice {
  kind: 'ok' | 'error'
  /** Already-escaped HTML. */
  html: string
}

function maskId(id: string): string {
  return id.length <= 4 ? '****' : `${'*'.repeat(Math.min(8, id.length - 4))}${id.slice(-4)}`
}

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function ordersText(estimate: OrdersEstimate): string {
  if (estimate.source === 'override') return `${estimate.count} (set by you)`
  if (estimate.source === 'none') return 'not counted yet (0 assumed)'
  return `${estimate.count} (counted by Steve on ${(estimate.countedAt as string).slice(0, 10)})`
}

function signInPage(error?: string, status = 200, headers?: Headers): Response {
  return page(
    'Sign in',
    `<h1>Steve MCP settings</h1>
<p>Sign in with your email to add your niceshops Steve credentials, create API keys or delete your account.</p>
${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
<form method="post" action="/login">
<label for="email">Your email</label>
<input id="email" type="email" name="email" required autocomplete="email">
<p><button class="primary" type="submit">Email me a sign-in link</button></p>
</form>
<p class="note">Open the link on this computer, in this browser. It works once, for 15 minutes.</p>`,
    { status, headers },
  )
}

function credentialsSection(tenant: Tenant, csrf: string): string {
  const blocks = ENVS.map(({ env, label }) => {
    const creds = tenant.credentials[env]
    const status = creds
      ? `Set up: shop <strong>${escapeHtml(creds.shopCode)}</strong>, client id ${escapeHtml(maskId(creds.clientId))}.`
      : 'Not set up.'
    return `<h3>${label}</h3><p>${status}</p>
<form method="post" action="/settings/credentials">
<input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="env" value="${env}">
<label>Client id <input type="text" name="clientId" required maxlength="${MAX_FIELD_LENGTH}" autocomplete="off"></label>
<label>Client secret <input type="password" name="clientSecret" required maxlength="${MAX_FIELD_LENGTH}" autocomplete="off"></label>
<label>Shop code <input type="text" name="shopCode" required maxlength="${MAX_FIELD_LENGTH}" autocomplete="off"></label>
<p><button type="submit">${creds ? 'Check and replace' : 'Check and save'}</button></p>
</form>`
  })
  return `<h2>Steve credentials</h2>
<p class="note">Use the API credentials niceshops gave you (client id, client secret, shop code). We check them with Steve before saving and store them encrypted. Saving again replaces them, for example after you rotate the secret.</p>
${blocks.join('\n')}`
}

async function budgetSection(s: Services, tenant: Tenant): Promise<string> {
  const rows: string[] = []
  for (const { env, label } of ENVS) {
    if (!tenant.credentials[env]) continue
    const orders = await peekOrderCount(s.db, tenant, env, s.now())
    const usage = await s.budget.usage(tenant.tenantId, env, s.now())
    const cap = budgetCap(orders.count)
    rows.push(
      `<tr><td>${label}</td><td>${usage.total.toLocaleString('en-US')}</td><td>${cap.toLocaleString('en-US')}</td><td>${escapeHtml(ordersText(orders))}</td></tr>`,
    )
  }
  const table = rows.length
    ? `<table><tr><th>Environment</th><th>Used (14 days)</th><th>Limit</th><th>Orders (14 days)</th></tr>${rows.join('')}</table>`
    : '<p>Add credentials to see the budget.</p>'
  return `<h2>Request budget</h2>
<p>niceshops allows about 10 000 requests plus 100 per order every 14 days. This counts the requests this server made for you.</p>
${table}`
}

function ordersSection(tenant: Tenant, csrf: string): string {
  const value = tenant.settings.ordersOverride
  return `<h2>Orders per 14 days</h2>
<p>Steve counts your orders once a day to work out the limit. If you know better, set the number here; leave it empty to use Steve's count.</p>
<form method="post" action="/settings/orders">
<input type="hidden" name="csrf" value="${csrf}">
<label>Orders in 14 days <input type="number" name="orders" min="0" max="${MAX_ORDERS}" step="1" value="${value ?? ''}"></label>
<p><button type="submit">Save</button></p>
</form>`
}

async function apiKeySection(s: Services, tenant: Tenant, csrf: string): Promise<string> {
  const keys = await listApiKeys(s.db, tenant.tenantId)
  const rows = keys
    .map(
      (k) => `<tr><td>${escapeHtml(k.name)}</td><td><code>${escapeHtml(k.prefix)}...</code></td><td>${day(k.createdAt)}</td>
<td>${k.lastUsedAt === undefined ? 'never' : day(k.lastUsedAt)}</td>
<td><form class="inline" method="post" action="/settings/api-keys/revoke"><input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="id" value="${escapeHtml(k.id)}"><button type="submit">Revoke</button></form></td></tr>`,
    )
    .join('')
  return `<h2>API keys</h2>
<p>For the REST API: send <code>Authorization: Bearer &lt;key&gt;</code> to <code>${escapeHtml(s.publicUrl)}/api/tools/{tool}</code>. MCP apps do not need a key; they sign in with your email.</p>
${keys.length ? `<table><tr><th>Name</th><th>Key</th><th>Created</th><th>Last used</th><th></th></tr>${rows}</table>` : '<p>No API keys yet.</p>'}
<form method="post" action="/settings/api-keys">
<input type="hidden" name="csrf" value="${csrf}">
<label>Name <input type="text" name="name" maxlength="60" placeholder="for example: reporting script"></label>
<p><button type="submit">Create API key</button></p>
</form>`
}

const PRIVACY = `<h2>Privacy</h2>
<p>We store your email address, your Steve credentials (encrypted with a key only this server holds), Steve access tokens until they expire (encrypted), daily request counts for the budget, your order count, and API keys as one-way hashes.
We do not keep what Steve returns (orders, customers, addresses, stock): it passes through to your app and is not stored.
Sign-in emails are sent through Brevo. Deleting your account removes all of it and disconnects every app.</p>`

function deleteSection(csrf: string): string {
  return `<h2>Delete account</h2>
<p>Removes your credentials, cached tokens, API keys and counts, and disconnects every connected app. This cannot be undone.</p>
<form method="post" action="/settings/delete">
<input type="hidden" name="csrf" value="${csrf}">
<label>Type ${DELETE_CONFIRMATION} to confirm <input type="text" name="confirm" autocomplete="off"></label>
<p><button type="submit">Delete my account</button></p>
</form>`
}

async function dashboard(s: Services, user: User, session: Session, notice?: Notice, status = 200): Promise<Response> {
  const tenant = await loadTenant(s.db, s.keyring, user.tenantId)
  // The account was deleted by another request after this one read the user.
  if (!tenant) return signInPage('Your session ended. Sign in again.', 401, new Headers({ 'Set-Cookie': clearCookie(SESSION_COOKIE) }))
  const csrf = await csrfToken(s.keyring, session)
  const body = `<h1>Steve MCP settings</h1>
<p>Signed in as <strong>${escapeHtml(user.email)}</strong>.
<form class="inline" method="post" action="/logout"><button type="submit">Sign out</button></form></p>
${notice ? `<p class="${notice.kind}">${notice.html}</p>` : ''}
${credentialsSection(tenant, csrf)}
${await budgetSection(s, tenant)}
${ordersSection(tenant, csrf)}
${await apiKeySection(s, tenant, csrf)}
${PRIVACY}
${deleteSection(csrf)}`
  return page('Settings', body, { status })
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name)
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return trimmed.length > 0 && trimmed.length <= MAX_FIELD_LENGTH ? trimmed : undefined
}

function envField(form: FormData): SteveEnv | undefined {
  const value = form.get('env')
  return value === 'sandbox' || value === 'prod' ? value : undefined
}

/** A side step that must not decide the answer: a failure is logged (error kind only) and skipped. */
async function bestEffort(event: string, step: () => Promise<unknown>): Promise<void> {
  try {
    await step()
  } catch (err) {
    console.warn(JSON.stringify({ level: 'warn', event, errorKind: errorKind(err) }))
  }
}

async function saveCredentialsAction(s: Services, user: User, session: Session, form: FormData): Promise<Response> {
  const env = envField(form)
  const clientId = field(form, 'clientId')
  const clientSecret = field(form, 'clientSecret')
  const shopCode = field(form, 'shopCode')
  if (!env || !clientId || !clientSecret || !shopCode) {
    return dashboard(s, user, session, { kind: 'error', html: 'Fill in the client id, the client secret and the shop code.' }, 400)
  }
  // Each check calls Steve from our shared egress: cap it per tenant before any call.
  if (!(await withinLimit(s.env.CREDENTIAL_SAVE_LIMITER, user.tenantId))) {
    return rateLimited('CREDENTIAL_SAVE_LIMITER', TOO_MANY_ATTEMPTS)
  }
  const credentials: SteveCredentials = { clientId, clientSecret, shopCode }
  const check = await checkSteveCredentials(env, credentials)
  await bestEffort('budget.record_failed', () => s.budget.record(user.tenantId, env, check.counts, s.now()))
  if (!check.ok) {
    return dashboard(s, user, session, { kind: 'error', html: `Not saved. ${escapeHtml(check.message)}` }, 400)
  }
  await saveCredentials(s.db, s.keyring, user.tenantId, env, credentials, s.now())
  // Old tokens are keyed by the old secret and never read again; this only frees the space.
  await bestEffort('token_cache.clear_failed', () => deleteTenantTokens(s.env.TOKEN_CACHE, user.tenantId))
  return dashboard(s, user, session, { kind: 'ok', html: 'Checked with Steve and saved.' })
}

async function ordersAction(s: Services, user: User, session: Session, form: FormData): Promise<Response> {
  const raw = String(form.get('orders') ?? '').trim()
  const value = Number(raw)
  if (raw !== '' && !(Number.isInteger(value) && value >= 0 && value <= MAX_ORDERS)) {
    return dashboard(s, user, session, { kind: 'error', html: `Enter a whole number from 0 to ${MAX_ORDERS}, or leave it empty.` }, 400)
  }
  await setOrdersOverride(s.db, user.tenantId, raw === '' ? null : value)
  return dashboard(s, user, session, { kind: 'ok', html: raw === '' ? "Using Steve's order count." : 'Order count saved.' })
}

async function createKeyAction(s: Services, user: User, session: Session, form: FormData): Promise<Response> {
  const { key } = await createApiKey(s.db, { tenantId: user.tenantId, userId: user.id }, apiKeyName(form.get('name')), s.now())
  return dashboard(s, user, session, {
    kind: 'ok',
    html: `New API key (copy it now, it is not shown again):<br><code>${escapeHtml(key)}</code>`,
  })
}

async function revokeKeyAction(s: Services, user: User, session: Session, form: FormData): Promise<Response> {
  const revoked = await revokeApiKey(s.db, user.tenantId, String(form.get('id') ?? ''), s.now())
  return revoked
    ? dashboard(s, user, session, { kind: 'ok', html: 'API key revoked.' })
    : dashboard(s, user, session, { kind: 'error', html: 'That API key was not found.' }, 404)
}

/** Revoke every OAuth grant (and its tokens) a user holds. */
async function revokeAllGrants(s: Services, userId: string): Promise<void> {
  let cursor: string | undefined
  do {
    const page = await s.oauth.listUserGrants(userId, { cursor })
    for (const grant of page.items) await s.oauth.revokeGrant(grant.id, userId)
    cursor = page.cursor
  } while (cursor)
}

async function deleteAction(s: Services, user: User, session: Session, form: FormData): Promise<Response> {
  if (form.get('confirm') !== DELETE_CONFIRMATION) {
    return dashboard(s, user, session, { kind: 'error', html: `Type ${DELETE_CONFIRMATION} to confirm.` }, 400)
  }
  // Outside systems first: if one fails, the account still exists and the user can retry.
  for (const member of await listTenantUsers(s.db, user.tenantId)) await revokeAllGrants(s, member.id)
  await deleteTenantTokens(s.env.TOKEN_CACHE, user.tenantId)
  await deleteTenantData(s.db, user.tenantId)
  return messagePage('Account deleted', 'Your account and everything stored for it are gone, and every connected app is disconnected.', {
    headers: new Headers({ 'Set-Cookie': clearCookie(SESSION_COOKIE) }),
  })
}

type Action = (s: Services, user: User, session: Session, form: FormData) => Promise<Response>

const ACTIONS = new Map<string, Action>([
  ['/settings/credentials', saveCredentialsAction],
  ['/settings/orders', ordersAction],
  ['/settings/api-keys', createKeyAction],
  ['/settings/api-keys/revoke', revokeKeyAction],
  ['/settings/delete', deleteAction],
])

/** /settings, /settings/*, /login and /logout. Returns undefined for other paths. */
export async function handleSettings(s: Services, request: Request): Promise<Response | undefined> {
  const { pathname } = new URL(request.url)
  const method = request.method
  if (pathname === '/login') {
    if (method !== 'POST') return undefined
    const email = normalizeEmail((await request.formData()).get('email'))
    return email ? startSignIn(s, request, email, 'settings') : signInPage('Enter a valid email address.', 400)
  }
  if (pathname === '/logout') {
    if (method !== 'POST') return undefined
    return messagePage('Signed out', 'You are signed out of the settings in this browser. Connected apps stay connected.', {
      headers: new Headers({ 'Set-Cookie': clearCookie(SESSION_COOKIE) }),
    })
  }
  const action = ACTIONS.get(pathname)
  if (pathname !== '/settings' && !action) return undefined
  const signedIn = await currentUser(s, request)
  if (pathname === '/settings' && method === 'GET') {
    return signedIn ? dashboard(s, signedIn.user, signedIn.session) : signInPage()
  }
  if (method !== 'POST' || !action) return undefined
  if (!signedIn) return signInPage('Your session ended. Sign in again.', 401)
  const form = await request.formData()
  if (!(await checkCsrf(s.keyring, signedIn.session, form.get('csrf')))) {
    return messagePage('Form expired', 'Reload the settings page and try again.', { status: 403 })
  }
  return action(s, signedIn.user, signedIn.session, form)
}
