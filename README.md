# steve-mcp

> **Unofficial.** This project is not affiliated with, endorsed by, or supported by niceshops GmbH or Steve. "Steve" and "niceshops" are names of their respective owners.

A local Model Context Protocol (MCP) server that gives AI apps read-only tools for the Steve Fulfillment API v2: orders, deliveries, stock, products, inbound deliveries and reports. It runs on your own computer over stdio. Built on `@vrsttl/steve-api-client`.

## Privacy model

- **Local only.** Each operator runs steve-mcp on their own device with their own niceshops API credentials. There is no hosted server and nothing to sign up for. (A hosted version existed until 2026-12-16 and was retired; its servers and data are deleted.)
- **Your credentials stay with you.** They are read from environment variables (or the Claude Desktop extension settings) and are only ever sent to niceshops, to get a Steve access token. We store nothing and receive nothing.
- **Tokens live in memory.** The Steve access token is cached in the running process only, never written to disk.
- **Logs go to stderr** and carry event names, error kinds and status codes, never credentials, tokens or response bodies. The startup line names the configured environments and shop codes only.
- Every tool is read-only.

## Requirements

- Node.js 22 or newer (`node --version`).
- A Steve API client (client ID, client secret) and your shop code, from niceshops, for the sandbox, production or both.

## Quick start: npx

Every client starts steve-mcp the same way: `"command": "npx", "args": ["-y", "steve-mcp"]` plus your credentials in `env`. npx downloads the package from the public npm registry; there is nothing to clone or build and no registry setup. (The package is not published yet; this is how it will be installed once it is.)

To check it by hand:

```bash
npx -y steve-mcp --version
STEVE_CLIENT_ID=... STEVE_CLIENT_SECRET=... STEVE_SHOP_CODE=... npx -y steve-mcp
```

The second command prints `steve-mcp: sandbox (shop ...); default sandbox` on stderr and waits for an MCP client on stdin. Press Ctrl+C to stop.

Each example configures the sandbox only. Add the `STEVE_PROD_*` set (or switch to `STEVE_ENV=prod`) for production. Put real values only in your user-level config, never in a file you commit.

The "Checked" column says whether the format was compared with the client's official documentation on 2026-12-16.

| Client | Config | Checked |
|---|---|---|
| Claude Desktop | `claude_desktop_config.json` | yes, modelcontextprotocol.io |
| Claude Code | `claude mcp add` | yes, code.claude.com |
| Cursor | `.cursor/mcp.json` | no (the docs URL redirected elsewhere); same `mcpServers` shape as Claude Desktop |
| VS Code (Copilot) | `.vscode/mcp.json` | yes, code.visualstudio.com |
| Gemini CLI | `~/.gemini/settings.json` | yes, gemini-cli docs |
| ChatGPT desktop app / Codex | `~/.codex/config.toml` | format yes; running steve-mcp in the ChatGPT desktop app is **unverified** |

### Claude Desktop

Settings > Developer > Edit Config opens `claude_desktop_config.json` (macOS `~/Library/Application Support/Claude/`, Windows `%APPDATA%\Claude\`, Linux `~/.config/Claude/`):

```json
{
  "mcpServers": {
    "steve": {
      "command": "npx",
      "args": ["-y", "steve-mcp"],
      "env": {
        "STEVE_CLIENT_ID": "your-client-id",
        "STEVE_CLIENT_SECRET": "your-client-secret",
        "STEVE_SHOP_CODE": "YOURSHOP"
      }
    }
  }
}
```

Quit and restart Claude Desktop. Or use the one-click extension (see below).

### Claude Code

```bash
claude mcp add --scope user \
  --env STEVE_CLIENT_ID=your-client-id \
  --env STEVE_CLIENT_SECRET=your-client-secret \
  --env STEVE_SHOP_CODE=YOURSHOP \
  --transport stdio steve -- npx -y steve-mcp
```

`--scope user` keeps the entry in your own `~/.claude.json` rather than a project `.mcp.json` that could be committed. Check with `claude mcp list`.

### Cursor

`.cursor/mcp.json` in a project, or `~/.cursor/mcp.json` for all projects (not re-checked against Cursor's docs):

```json
{
  "mcpServers": {
    "steve": {
      "command": "npx",
      "args": ["-y", "steve-mcp"],
      "env": {
        "STEVE_CLIENT_ID": "your-client-id",
        "STEVE_CLIENT_SECRET": "your-client-secret",
        "STEVE_SHOP_CODE": "YOURSHOP"
      }
    }
  }
}
```

### VS Code

`.vscode/mcp.json`. The `inputs` entry makes VS Code ask for the secret on first start and keep it out of the file:

```json
{
  "inputs": [
    { "type": "promptString", "id": "steve-client-secret", "description": "Steve client secret", "password": true }
  ],
  "servers": {
    "steve": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "steve-mcp"],
      "env": {
        "STEVE_CLIENT_ID": "your-client-id",
        "STEVE_CLIENT_SECRET": "${input:steve-client-secret}",
        "STEVE_SHOP_CODE": "YOURSHOP"
      }
    }
  }
}
```

This format, and `${input:...}` in particular, works only in VS Code's "Local" harness: select it in the chat session. VS Code's reference recommends `~/.copilot/mcp-config.json` (`mcpServers` shape) for new Copilot harness setups, which does not support `${input:...}`; we have not checked how that file references environment variables.

### Gemini CLI

`~/.gemini/settings.json` (or `.gemini/settings.json` in a project). Gemini CLI expands `$VAR` and `${VAR}` in `env`, so the secret can stay in your shell environment:

```json
{
  "mcpServers": {
    "steve": {
      "command": "npx",
      "args": ["-y", "steve-mcp"],
      "env": {
        "STEVE_CLIENT_ID": "your-client-id",
        "STEVE_CLIENT_SECRET": "$STEVE_CLIENT_SECRET",
        "STEVE_SHOP_CODE": "YOURSHOP"
      }
    }
  }
}
```

An undefined variable expands to an empty string, which steve-mcp reports as an incomplete set.

### ChatGPT desktop app and Codex (unverified)

OpenAI's docs say the ChatGPT desktop app, the Codex CLI and the IDE extension share `~/.codex/config.toml` and support stdio servers (desktop app: Settings > MCP servers). We have not run steve-mcp in the ChatGPT desktop app yet. ChatGPT on the web cannot use local servers.

```toml
[mcp_servers.steve]
command = "npx"
args = ["-y", "steve-mcp"]

[mcp_servers.steve.env]
STEVE_CLIENT_ID = "your-client-id"
STEVE_CLIENT_SECRET = "your-client-secret"
STEVE_SHOP_CODE = "YOURSHOP"
```

## Configuration

| Variable | Required | What |
|---|---|---|
| `STEVE_ENV` | no | `sandbox` (default) or `prod`. Names the environment of the unprefixed set below and is the default for tools that do not name one |
| `STEVE_CLIENT_ID`, `STEVE_CLIENT_SECRET`, `STEVE_SHOP_CODE` | one set | Credentials for `STEVE_ENV` |
| `STEVE_SANDBOX_CLIENT_ID`, `STEVE_SANDBOX_CLIENT_SECRET`, `STEVE_SANDBOX_SHOP_CODE` | optional | Sandbox credentials, to serve both environments from one install |
| `STEVE_PROD_CLIENT_ID`, `STEVE_PROD_CLIENT_SECRET`, `STEVE_PROD_SHOP_CODE` | optional | Production credentials, likewise |
| `STEVE_ORDERS_PER_14D` | optional | Orders in the last 14 days, for the budget (see Budget) |

Rules:

- At least one complete set (all three values) must be configured, or the server exits at startup with a message on stderr.
- A set with only some of its three values is an error that names the missing variables (never the values).
- Do not configure the same environment twice (for example `STEVE_CLIENT_*` with `STEVE_ENV=sandbox` plus `STEVE_SANDBOX_*`).
- Without `STEVE_ENV`, tools default to the sandbox when it is configured, otherwise production.
- Every tool takes an optional `env` argument (`sandbox` or `prod`). An environment without credentials is refused with a message naming the variables to set.
- Empty values count as unset.

## One-click for Claude Desktop (.mcpb)

An alternative to the npx setup, for Claude Desktop only.

1. Get `steve-mcp.mcpb` (CI builds it on every run as the `steve-mcp-mcpb` artifact; build it yourself with `pnpm bundle`).
2. Double-click it, or drag it into Claude Desktop under Settings > Extensions.
3. Fill in the sandbox fields, the production fields, or both. If you fill in only the production fields, set Default environment to `prod`: it starts as `sandbox`, and the server refuses to start when that environment has no credentials. Client secrets are `sensitive` fields: masked on entry and, per the MCPB spec, "stored securely" by Claude Desktop (expected to be the OS keychain; not confirmed by us).

The server is inside the file, so it needs no npx or internet access to npm.

## Tools

All are read-only. Each takes an optional `env` (`sandbox` or `prod`); without it the default environment is used (see Configuration). List tools read one Steve page per call (`limit` 1 to 100, default 20) and return a `next` cursor.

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
| `api_budget_status` | no request, or one `GET /order` per environment per session for the order count |

Errors carry a stable `code` (`invalid_input`, `not_found`, `no_credentials`, `steve_auth_failed`, `steve_rate_limited`, `steve_unavailable`, `steve_rejected_request`, ...) and a plain message. Tokens and upstream messages are never returned, with one exception: when Steve rejects a request (`steve_rejected_request`), its `errors[].code` and `errors[].message` are shown (up to 5, each cut to 200 characters), never the rest of the response body.

## Budget

niceshops allows about **10 000 + 100 x orders** requests per 14 days per API account.

- `api_budget_status` counts the Steve requests **this steve-mcp process** made since it started (this session). Restarting the app starts again at zero. Earlier sessions, other installs and other apps using the same credentials are not included, so the real usage can be higher. The answer says `"scope": "session"`.
- The order count comes from `STEVE_ORDERS_PER_14D` when set. Otherwise steve-mcp asks Steve once per environment per session, on the first budget check (one `GET /order` filtered to the last 14 days, page size 1). If that fails, the cap assumes 0 orders and the next check asks again.
- Large lookups (long lists, many pages, stock for hundreds of SKUs) cost one request per page. Check the budget first.

## Troubleshooting

| Symptom | Fix |
|---|---|
| The app shows the server as failed right after start | Read the server's stderr (Claude Desktop: `~/Library/Logs/Claude/mcp-server-*.log` on macOS, `%APPDATA%\Claude\logs` on Windows). The first line names the missing or invalid variable. |
| `No Steve credentials are configured` | Set one full set: `STEVE_CLIENT_ID`, `STEVE_CLIENT_SECRET`, `STEVE_SHOP_CODE`. |
| `Incomplete Steve credentials: also set ...` | Add the named variable; a set needs all three values. |
| `needs Node.js 22 or newer` | Update Node.js. MCP apps use the `node`/`npx` on their PATH, which may differ from your terminal's. |
| `npm error 404` from npx | The package name is wrong or not published yet. Run `npm view steve-mcp version` to check. |
| Tool error `no_credentials` | The tool asked for an environment you did not configure. Add its set and restart the app, or leave `env` empty. |
| Tool error `steve_auth_failed` | Steve rejected the client ID or secret for that environment. Sandbox and production use different credentials. |
| Tool error `steve_rate_limited` | Wait for the time given in `retryAfterSeconds`, and check `api_budget_status`. |
| Changed a setting but nothing happens | MCP apps read the configuration when they start the server: restart the app (or reload the server). |

## Development

Requires Node 22+ and pnpm 10. Only development needs GitHub Packages: `@vrsttl/steve-api-client` comes from there, so export a token with `read:packages` as `NODE_AUTH_TOKEN` before `pnpm install`. The build bundles it (and every other dependency) into `dist/steve-mcp.js`, so the published package installs from the public npm registry alone; `pnpm check:pack` proves that by installing the packed tarball with no npm config or token.

```bash
pnpm install
pnpm typecheck
pnpm test:coverage   # unit tests and a stdio end-to-end test, 100% coverage
pnpm build           # dist/steve-mcp.js, one esbuild bundle with every dependency inside
pnpm check:pack      # install the packed tarball with no .npmrc or token, run --version
pnpm bundle          # steve-mcp.mcpb from mcpb/manifest.json (validated with mcpb validate)
```

The end-to-end test builds the bin, spawns it and talks MCP over stdio against a local stand-in for Steve. It points the server there with `STEVE_MCP_TEST_API_URL`, a test-only variable that only accepts plain `http` on `127.0.0.1` or `localhost`.

## Releasing

Releases publish from GitHub Actions through npm trusted publishing (OIDC): no npm token and no 2FA prompt. A pushed `vX.Y.Z` tag runs `.github/workflows/release.yml`, which type-checks, tests, builds, checks the versions, publishes to npm and attaches `steve-mcp.mcpb` to the GitHub release for the tag (created with generated notes if it does not exist).

1. Bump the version in all three places: `package.json`, `mcpb/manifest.json` and `SERVER_VERSION` in `src/version.ts`.
2. Open a PR and merge it.
3. Update `main` so `HEAD` is the merge commit, then tag it and push the tag:

   ```bash
   git switch main && git pull --ff-only
   git tag vX.Y.Z && git push origin vX.Y.Z
   ```

The workflow stops before publishing if the tag is not a plain `vX.Y.Z`, if any of the three versions differs from the tag, or if that version is already on npm (`node scripts/check-release-version.mjs vX.Y.Z` runs the first two checks locally).

### One-time npmjs.com setup

1. On npmjs.com open the `steve-mcp` package, then **Settings**, **Trusted Publisher**, **GitHub Actions**.
2. Organization or user: `vrsttl`. Repository: `steve-mcp`. Workflow filename: `release.yml` (the file name only, not the path). Environment name: leave empty (the workflow uses no GitHub environment).
3. Allow `npm publish` for this publisher (the workflow publishes directly; staged publishing is always allowed on top).
4. Then, under **Settings**, **Publishing access**, choose **Require two-factor authentication and disallow tokens**. Trusted publishing keeps working, since it does not use tokens.

The same publisher can be added from the CLI (npm 11.15.0+, account 2FA on): `npm trust github steve-mcp --repo vrsttl/steve-mcp --file release.yml --allow-publish`.

Notes:

- npm discards a new trusted publisher that has not published within 2 days, so set it up shortly before the first tagged release.
- The workflow installs npm 11.5.1+ on Node 24 (trusted publishing needs npm 11.5.1 and Node 22.14.0 or newer) and only runs on GitHub-hosted runners.
- npm adds a provenance attestation automatically, but only for a public repository; while `vrsttl/steve-mcp` is private, releases publish without provenance.

## License

MIT, see [LICENSE](LICENSE). Copyright (c) 2026 Attila Veres. "Steve" and "niceshops" are names of their respective owners; this project is unofficial and not affiliated with them.
