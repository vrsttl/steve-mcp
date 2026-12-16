# steve-mcp

> **Unofficial.** This project is not affiliated with, endorsed by, or supported by niceshops GmbH or Steve. "Steve" and "niceshops" are names of their respective owners.

A remote Model Context Protocol (MCP) server on Cloudflare Workers that exposes the Steve Fulfillment API v2 as tools for AI agents, plus the same tools over REST. Built on `@vrsttl/steve-api-client`.

## Status

The hosted multi-tenant server at steve-mcp.pizzamania.store was retired on 2026-12-16. steve-mcp is becoming a local stdio MCP package that each operator runs on their own device with their own niceshops credentials: single-operator, and no credentials are stored by us.

Every tool in this repo is read-only today. Error messages from Steve are shown only to the operator who made the request.

The sections below still describe the retired hosted server and will be rewritten with the local-package conversion.

## Routes

| Route | What |
|---|---|
| `POST /mcp` | Retired hosted server only: MCP over Streamable HTTP (stateless, MCP SDK v2). Needs an OAuth access token with `steve:read` |
| `GET /.well-known/oauth-protected-resource/mcp`, `GET /.well-known/oauth-authorization-server` | OAuth discovery (RFC 9728, RFC 8414) |
| `POST /oauth/register`, `POST /oauth/token`, `GET/POST /authorize` | Dynamic client registration (and Client ID Metadata Documents), token endpoint, consent |
| `GET/POST /auth/magic` | Emailed sign-in link: GET shows a button, POST signs in |
| `/settings` | Sign in, Steve credentials, order count, budget, API keys, delete account |
| `POST /api/tools/{name}` | Run a tool with `Authorization: Bearer <API key>`; JSON body is the input, answer is `{ "env": ..., "result": ... }` (`env` is the Steve environment that answered) or `{ "error": { code, message } }` |
| `GET /api/openapi.json` | OpenAPI 3.1 for the REST routes |
| `GET /health` | Liveness |

## Sign-in and tenancy

- **Accounts.** One user per tenant, created at first sign-in by email. The tables allow more users per tenant later.
- **Email sign-in.** A link that works once, for 15 minutes, stored only as a hash.
  - Opening the link (GET) only shows a "Sign in" button, so mail scanners use nothing up. The POST signs in.
  - The link only works in the browser that asked for it: a signed, httpOnly nonce cookie must match. Desktop MCP apps finish on a localhost port, so the link must be opened on that computer.
- **MCP apps.** OAuth 2.1 with PKCE, through `@cloudflare/workers-oauth-provider`. Public clients are allowed.
  - Scopes: `steve:read` (always granted), `steve:write` (unused yet), `offline_access`.
  - A grant stores only `{ tenantId, userId }`. Every request checks that the user still belongs to that tenant and loads the tenant fresh from D1. The client cannot name a tenant.
- **REST.** API keys created on the settings page, shown once, stored as SHA-256 hashes.
- **Secrets.** Steve credentials (D1) and cached Steve access tokens (KV) are encrypted with AES-GCM. Each tenant has its own keys, derived from `MASTER_KEY` with HKDF. Credentials are checked against Steve (token plus `GET /shop`) before they are saved.
- **Limits.** Over a limit the answer is 429 with `Retry-After`; no email is sent and Steve is not called. The warning log names the limiter only, never the email or the IP.
  - Sign-in emails (`/login`, `/authorize`): 10 per minute per client IP (Rate Limiting binding `SIGNIN_IP_LIMITER`), 3 per 15 minutes per address and IP, and 10 per hour per address from any IP (both counted in D1). IPs are kept only as an HMAC under a key derived from `MASTER_KEY`; requests without `CF-Connecting-IP` share one allowance.
  - Saving Steve credentials: 5 per minute per tenant (`CREDENTIAL_SAVE_LIMITER`).
  - Rate Limiting bindings count per Cloudflare location and are approximate.

## Budget

niceshops allows about 10 000 + 100 x orders requests per 14 days. Request counts are kept in D1 per tenant, environment, endpoint and UTC day. The window is the last 14 days rounded out to whole days, so it can count up to a day extra but never misses a request. The order count comes from Steve at most once a day per tenant and environment (one `GET /order` with `totalCount`, cached in D1). It can be set by hand in the settings.

## Tools

All are read-only. Each takes an optional `env` (`sandbox` or `prod`); it defaults to the sandbox when the tenant has sandbox credentials, else production. List tools read one Steve page per call (`limit` 1 to 100, default 20) and return a `next` cursor.

| Tool | Steve operation |
|---|---|
| `order_get` | `GET /order/{orderNumber}` |
| `order_list` | `GET /order` |
| `delivery_list` | `GET /delivery` (tracking and serial filters are matched within the returned page) |
| `delivery_document` | `GET /delivery/{deliveryNumber}/document/{documentCode}` (delivery slip PDF only) |
| `delivery_expense_quote` | `GET /delivery-expense` |
| `delivery_service_list` | `GET /delivery-service` |
| `stock_get` | `GET /stock` (batched, 100 SKUs per request, up to 500) |
| `product_get` | `GET /product/{productNumber}` |
| `product_list` | `GET /product` |
| `product_journal` | `GET /product-journal`, `GET /product/{productNumber}/journal` |
| `product_draft_list` | `GET /product-draft` |
| `supplier_list`, `brand_list`, `manufacturer_list` | `GET /supplier`, `/brand`, `/manufacturer` |
| `product_unit_list`, `country_list`, `packaging_list` | `GET /product-unit`, `/country`, `/packaging` |
| `inbound_delivery_list` | `GET /inbound-delivery` |
| `inbound_delivery_get` | `GET /inbound-delivery/{inboundDeliveryNumber}` |
| `report_inventory_movements` | `GET /report/inventory-movements` |
| `report_clearing_orders` | `GET /report/clearing/orders` |
| `api_budget_status` | at most one `GET /order` per day for the order count |

Errors carry a stable `code` (`invalid_input`, `not_found`, `no_credentials`, `unauthorized`, `steve_auth_failed`, `steve_rate_limited`, `steve_unavailable`, `steve_rejected_request`, ...) and a plain message. Tokens and upstream messages are never returned, with one exception: when Steve rejects a request (`steve_rejected_request`), its `errors[].code` and `errors[].message` are shown (up to 5, each cut to 200 characters), never the rest of the response body.

## Development

Requires Node 22+ and pnpm 10. `@vrsttl/steve-api-client` comes from GitHub Packages: export a token with `read:packages` as `NODE_AUTH_TOKEN` before `pnpm install`.

```bash
pnpm install
cp .dev.vars.example .dev.vars    # MASTER_KEY, BREVO_API_KEY, PUBLIC_URL
pnpm exec wrangler d1 migrations apply DB --local
pnpm dev                          # wrangler dev
pnpm typecheck
pnpm test:coverage                # unit tests (100% coverage) plus a workerd integration test
pnpm build                        # wrangler deploy --dry-run, nothing is uploaded
pnpm types                        # regenerate worker-configuration.d.ts after editing wrangler.jsonc
```

Bindings: D1 `DB` (schema in `migrations/`), KV `TOKEN_CACHE` (encrypted Steve tokens), KV `OAUTH_KV` (OAuth clients, grants, tokens). Secrets: `MASTER_KEY`, `BREVO_API_KEY`.
