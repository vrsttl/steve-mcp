/**
 * Worker entry. Routes:
 *   /mcp                    MCP over Streamable HTTP (McpAgent, one Durable Object per session)
 *   /api/tools/{name}       REST (POST), same tools
 *   /api/openapi.json       OpenAPI 3.1 for the REST routes
 *   /, /health              liveness
 *
 * Authentication here is the dev tenant resolver (bearer token from Worker
 * secrets). PR B replaces it with OAuth 2.1 and per-tenant storage.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { McpAgent } from 'agents/mcp'

import { registerTools } from './adapters/mcp.js'
import { handleRest } from './adapters/rest.js'
import { ToolError, httpStatusFor } from './errors.js'
import { jsonLogger } from './logger.js'
import { createClientFactory } from './steve-client.js'
import { createDevTenantLoader, createDevTenantResolver } from './tenant.js'
import type { ClientFactory, ToolDeps } from './tools/registry.js'
import { SERVER_NAME, SERVER_VERSION } from './version.js'

/** What travels with an MCP session: the tenant id only, never credentials. */
export interface McpProps extends Record<string, unknown> {
  tenantId: string
}

export function clientFactoryFor(env: Env): ClientFactory {
  return createClientFactory({ tokenCache: env.TOKEN_CACHE, logger: jsonLogger })
}

export class SteveMcp extends McpAgent<Env, unknown, McpProps> {
  server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION })

  async init(): Promise<void> {
    registerTools(this.server, () => this.toolDeps())
  }

  /** Load the session's tenant fresh for every call, so credential changes apply at once. */
  async toolDeps(): Promise<ToolDeps> {
    const tenantId = this.props?.tenantId
    const tenant = tenantId === undefined ? undefined : await createDevTenantLoader(this.env)(tenantId)
    if (!tenant) {
      throw new ToolError('unauthorized', 'This session is not signed in. Reconnect with a valid access token.')
    }
    return { tenant, createClient: clientFactoryFor(this.env) }
  }
}

type McpFetch = (request: Request, env: Env, ctx: ExecutionContext) => Promise<Response>

const mcpHandler = SteveMcp.serve('/mcp', { binding: 'MCP_OBJECT' })

function errorJson(error: ToolError, headers: Record<string, string> = {}): Response {
  return Response.json({ error: error.toBody() }, { status: httpStatusFor(error.code), headers })
}

export async function route(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  mcpFetch: McpFetch = mcpHandler.fetch,
): Promise<Response> {
  const { pathname } = new URL(request.url)
  if (pathname === '/' || pathname === '/health') {
    return Response.json({ name: SERVER_NAME, version: SERVER_VERSION, status: 'ok' })
  }
  const resolveTenant = createDevTenantResolver(env)
  if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
    const tenant = await resolveTenant(request)
    if (!tenant) {
      return errorJson(
        new ToolError('unauthorized', 'Sign in first: send your access token as "Authorization: Bearer <token>".'),
        { 'WWW-Authenticate': 'Bearer' },
      )
    }
    // McpAgent.serve hands ctx.props to the session's Durable Object as this.props.
    Object.assign(ctx, { props: { tenantId: tenant.tenantId } satisfies McpProps })
    return mcpFetch(request, env, ctx)
  }
  const rest = await handleRest(request, { resolveTenant, createClient: clientFactoryFor(env) })
  return rest ?? errorJson(new ToolError('not_found', 'There is nothing at this address.'))
}

export default {
  fetch: (request, env, ctx) => route(request, env, ctx),
} satisfies ExportedHandler<Env>
