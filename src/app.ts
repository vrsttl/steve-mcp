/**
 * Everything outside /mcp (the OAuth provider's default handler):
 *   /, /health              liveness
 *   /authorize              consent and sign-in for MCP clients
 *   /auth/magic             emailed sign-in links (GET shows, POST signs in)
 *   /login, /logout         settings sign-in and sign-out
 *   /settings, /settings/*  onboarding and account
 *   /api/tools/{name}       REST, authenticated with an API key
 *   /api/openapi.json       OpenAPI 3.1
 * The provider itself answers discovery, /oauth/token and /oauth/register.
 */

import { handleRest } from './adapters/rest.js'
import { ToolError, httpStatusFor } from './errors.js'
import { servicesFor } from './services.js'
import { createApiKeyTenantResolver } from './tenant.js'
import { SERVER_NAME, SERVER_VERSION } from './version.js'
import { handleAuthorize } from './web/authorize.js'
import { messagePage } from './web/html.js'
import { handleSettings } from './web/settings.js'
import { MAGIC_PATH, finishMagicLink, showMagicLink } from './web/signin.js'

function notFound(): Response {
  const error = new ToolError('not_found', 'There is nothing at this address.')
  return Response.json({ error: error.toBody() }, { status: httpStatusFor(error.code) })
}

export async function handleApp(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url)
  if (pathname === '/' || pathname === '/health') {
    return Response.json({ name: SERVER_NAME, version: SERVER_VERSION, status: 'ok' })
  }
  const s = await servicesFor(env)
  if (pathname === '/authorize') return handleAuthorize(s, request)
  if (pathname === MAGIC_PATH) {
    if (request.method === 'GET') return showMagicLink(s, request)
    if (request.method === 'POST') return finishMagicLink(s, request)
    return messagePage('Not allowed', 'Open the link from your email.', { status: 405, headers: new Headers({ Allow: 'GET, POST' }) })
  }
  if (pathname.startsWith('/api/')) {
    const rest = await handleRest(request, {
      resolveTenant: createApiKeyTenantResolver(s.db, s.keyring),
      createClient: s.createClient,
      budget: s.budget,
      orderCount: s.orderCount,
    })
    return rest ?? notFound()
  }
  return (await handleSettings(s, request)) ?? notFound()
}
