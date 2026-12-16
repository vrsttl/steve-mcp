# steve-mcp

> **Unofficial.** This project is not affiliated with, endorsed by, or supported by niceshops GmbH or Steve. "Steve" and "niceshops" are names of their respective owners.

A remote Model Context Protocol (MCP) server on Cloudflare Workers that exposes the Steve Fulfillment API v2 as tools for AI agents, plus the same tools over REST. Built on `@vrsttl/steve-api-client`.

## Status

Read tools only. Authentication is a development stand-in (one tenant from Worker secrets, shared bearer token). OAuth 2.1, per-tenant encrypted storage in D1, onboarding and deployment come next. Nothing is deployed.

## Routes

| Route | What |
|---|---|
| `POST /mcp` | MCP over Streamable HTTP (`McpAgent`, one Durable Object per session) |
| `POST /api/tools/{name}` | Run a tool; JSON body is the input, answer is `{ "env": ..., "result": ... }` (`env` is `sandbox` or `prod`, the Steve environment that answered) or `{ "error": { code, message } }` |
| `GET /api/openapi.json` | OpenAPI 3.1 for the REST routes, generated from the tool schemas |
| `GET /health` | Liveness |

Every request except `/health` and the OpenAPI document needs `Authorization: Bearer <DEV_API_TOKEN>`.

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
| `api_budget_status` | none (local count) |

`api_budget_status` compares requests against about 10 000 + 100 x orders per 14 days. The count is kept in memory per Worker isolate for now, so it undercounts.

Errors carry a stable `code` (`invalid_input`, `not_found`, `no_credentials`, `steve_auth_failed`, `steve_rate_limited`, `steve_unavailable`, `steve_rejected_request`, ...) and a plain message. Steve response bodies, upstream messages and tokens are never returned.

## Development

Requires Node 22+ and pnpm 10. `@vrsttl/steve-api-client` comes from GitHub Packages: export a token with `read:packages` as `NODE_AUTH_TOKEN` before `pnpm install`.

```bash
pnpm install
cp .dev.vars.example .dev.vars   # fill in a dev token and Steve credentials
pnpm dev                          # wrangler dev
pnpm typecheck
pnpm test:coverage                # unit tests plus a workerd integration test
pnpm build                        # wrangler deploy --dry-run, nothing is uploaded
pnpm types                        # regenerate worker-configuration.d.ts after editing wrangler.jsonc
```

The D1 (`DB`) and KV (`TOKEN_CACHE`) ids in `wrangler.jsonc` are placeholders.
