/**
 * /mcp: the MCP endpoint behind the OAuth provider (MCP SDK v2 through
 * agents' stateless createMcpHandler; no Durable Object, no MCP session).
 *
 * The provider has already checked the bearer token and its audience and
 * hands over `ctx.auth` (scopes) and `ctx.props` (what the grant stored:
 * { tenantId, userId }). Here:
 *   - the token must carry steve:read (the provider advertises scopes but
 *     does not enforce them), else a 403 step-up challenge;
 *   - the grant's user must still exist and still belong to the grant's
 *     tenant, else 401 invalid_token so the client signs in again;
 *   - each tool call loads that tenant fresh from D1. The tenant comes only
 *     from the grant; the client cannot name one.
 */

import { insufficientScope, type OAuthResourceAuth } from '@cloudflare/workers-oauth-provider'
import { McpServer } from '@modelcontextprotocol/server'
import { createMcpHandler } from 'agents/mcp/server'

import { registerTools } from './adapters/mcp.js'
import { ToolError } from './errors.js'
import { servicesFor, type Services } from './services.js'
import { getUser } from './store/tenants.js'
import { loadTenantForUser } from './tenant.js'
import { READ_SCOPE } from './web/authorize.js'
import { SERVER_NAME, SERVER_VERSION } from './version.js'

export const MCP_ROUTE = '/mcp'

/** What a grant carries to the MCP endpoint: ids only, never credentials. */
export interface McpProps {
  tenantId: string
  userId: string
}

export function isMcpProps(value: unknown): value is McpProps {
  const props = value as Partial<McpProps> | null
  return typeof props?.tenantId === 'string' && typeof props.userId === 'string'
}

function invalidToken(s: Services): Response {
  const challenge = `Bearer error="invalid_token", error_description="This sign-in no longer matches an account. Connect again.", resource_metadata="${s.publicUrl}/.well-known/oauth-protected-resource${MCP_ROUTE}"`
  return Response.json(
    { error: 'invalid_token', error_description: 'This sign-in no longer matches an account. Connect again.' },
    { status: 401, headers: { 'WWW-Authenticate': challenge } },
  )
}

/** A fresh MCP server per request, its tools bound to the grant's tenant. */
export function createServer(s: Services, props: McpProps): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION })
  registerTools(server, async () => {
    const tenant = await loadTenantForUser(s.db, s.keyring, props.userId, props.tenantId)
    if (!tenant) throw new ToolError('unauthorized', 'This sign-in no longer matches an account. Connect the app again.')
    return { tenant, createClient: s.createClient, budget: s.budget, orderCount: s.orderCount }
  })
  return server
}

export const mcpApiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { auth } = ctx as ExecutionContext & { auth: OAuthResourceAuth }
    if (!auth.scope.includes(READ_SCOPE)) return insufficientScope(auth, [READ_SCOPE])
    const s = await servicesFor(env)
    const props = ctx.props
    if (!isMcpProps(props) || (await getUser(s.db, props.userId))?.tenantId !== props.tenantId) {
      return invalidToken(s)
    }
    const handler = createMcpHandler(() => createServer(s, props), {
      route: MCP_ROUTE,
      allowedHostnames: [new URL(s.publicUrl).hostname, 'localhost', '127.0.0.1'],
    })
    return handler(request, env, ctx)
  },
}
