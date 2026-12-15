# steve-mcp

> **Unofficial.** This project is not affiliated with, endorsed by, or supported by niceshops GmbH or Steve. "Steve" and "niceshops" are names of their respective owners.

A remote Model Context Protocol (MCP) server running on Cloudflare Workers that exposes the Steve Fulfillment API v2 (orders, deliveries, stock, inbound deliveries, product drafts) as MCP tools for AI agents. It is built on `@vrsttl/steve-api-client` and keeps credentials in Workers secrets, never in the client.

## Status

Scaffold only. No product code yet.

## Development

Requires Node 22+ and pnpm 10.

```bash
pnpm install
pnpm typecheck
pnpm test:coverage
```
