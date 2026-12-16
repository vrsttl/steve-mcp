/**
 * Worker entry: one Worker that is both the OAuth 2.1 authorization server
 * and its only resource, the MCP endpoint at /mcp.
 *
 * OAuthProvider answers discovery (RFC 8414, RFC 9728), /oauth/token and
 * /oauth/register (dynamic registration, and Client ID Metadata Documents for
 * clients that publish one), checks bearer tokens for /mcp and hands
 * everything else to the app (consent, sign-in links, settings, REST).
 */

import { OAuthProvider, type OAuthProviderOptions } from '@cloudflare/workers-oauth-provider'

import { handleApp } from './app.js'
import { MCP_ROUTE, mcpApiHandler } from './mcp.js'
import { publicUrlOf } from './services.js'
import { READ_SCOPE, SCOPES } from './web/authorize.js'

export function providerOptions(publicUrl: string): OAuthProviderOptions<Env> {
  return {
    apiRoute: MCP_ROUTE,
    apiHandler: mcpApiHandler,
    defaultHandler: { fetch: (request, env) => handleApp(request, env as Env) },
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: SCOPES,
    resourceMetadata: {
      resource: `${publicUrl}${MCP_ROUTE}`,
      authorization_servers: [publicUrl],
      resource_name: 'Steve MCP (unofficial)',
    },
    requiredScopes: [READ_SCOPE],
  }
}

const providers = new Map<string, OAuthProvider<Env>>()

export function providerFor(env: Env): OAuthProvider<Env> {
  const publicUrl = publicUrlOf(env)
  let provider = providers.get(publicUrl)
  if (!provider) {
    provider = new OAuthProvider<Env>(providerOptions(publicUrl))
    providers.set(publicUrl, provider)
  }
  return provider
}

export default {
  fetch: (request, env, ctx) => providerFor(env).fetch(request, env, ctx),
} satisfies ExportedHandler<Env>
