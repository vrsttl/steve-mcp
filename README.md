# steve-mcp

> **Unofficial.** This project is not affiliated with, endorsed by, or supported by niceshops GmbH or Steve. "Steve" and "niceshops" are names of their respective owners.

A local Model Context Protocol (MCP) server that gives AI apps tools for the Steve Fulfillment API v2: read tools for orders, deliveries, stock, products, inbound deliveries and reports, and write tools (each previewed, then confirmed) for minimum stock, product drafts, inbound deliveries and orders. It runs on your own computer over stdio. Built on `@vrsttl/steve-api-client`.

## Disclaimer

This is an unofficial project, not affiliated with or endorsed by niceshops. The software is provided "as is", without warranty of any kind. You use it entirely at your own risk. The authors and contributors accept no responsibility or liability for any use of this package or its results, including orders, cancellations, stock changes or other data written to your Steve account, lost sales, fees or other costs. This applies to every published version of this package, past and future. Check every preview before you confirm a write, and test against the sandbox first. The full terms are in [LICENSE](LICENSE) (MIT).

## Privacy model

- **Local only.** Each operator runs steve-mcp on their own device with their own niceshops API credentials. There is no hosted server and nothing to sign up for. (An earlier hosted version is retired.)
- **Your credentials stay with you.** They are read from environment variables (or the Claude Desktop extension settings) and are only ever sent to niceshops, to get a Steve access token. We store nothing and receive nothing.
- **Tokens live in memory.** The Steve access token is cached in the running process only, never written to disk.
- **Logs go to stderr** and carry event names, error kinds and status codes, never credentials, tokens or response bodies. The startup line names the configured environments and shop codes only.
- Read tools only read. Write tools change data in Steve only after a preview and an explicit confirm, and each confirm is logged on this device (see Write tools).

## Requirements

- Node.js 22 or newer (`node --version`).
- A Steve API client (client ID, client secret) and your shop code, from niceshops, for the sandbox, production or both.

## Quick start: npx

Every client starts steve-mcp the same way: `"command": "npx", "args": ["-y", "steve-mcp"]` plus your credentials in `env`. npx downloads the package from the public npm registry; there is nothing to clone or build and no registry setup.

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
| `STEVE_MCP_AUDIT_LOG` | optional | Absolute path of the write audit log. Default `~/.steve-mcp/audit.jsonl`. The order locks live in a `locks` folder next to it |

Rules:

- At least one complete set (all three values) must be configured, or the server exits at startup with a message on stderr.
- A set with only some of its three values is an error that names the missing variables (never the values).
- Do not configure the same environment twice (for example `STEVE_CLIENT_*` with `STEVE_ENV=sandbox` plus `STEVE_SANDBOX_*`).
- Without `STEVE_ENV`, tools default to the sandbox when it is configured, otherwise production.
- Every read tool takes an optional `env` argument (`sandbox` or `prod`). Write tools require it. An environment without credentials is refused with a message naming the variables to set.
- Empty values count as unset.

## One-click for Claude Desktop (.mcpb)

An alternative to the npx setup, for Claude Desktop only.

1. Get `steve-mcp.mcpb` (CI builds it on every run as the `steve-mcp-mcpb` artifact; build it yourself with `pnpm bundle`).
2. Double-click it, or drag it into Claude Desktop under Settings > Extensions.
3. Fill in the sandbox fields, the production fields, or both. If you fill in only the production fields, set Default environment to `prod`: it starts as `sandbox`, and the server refuses to start when that environment has no credentials. Client secrets are `sensitive` fields: masked on entry and, per the MCPB spec, "stored securely" by Claude Desktop (expected to be the OS keychain; not confirmed by us).

The server is inside the file, so it needs no npx or internet access to npm.

## Tools

### Read tools

Each takes an optional `env` (`sandbox` or `prod`); without it the default environment is used (see Configuration). List tools read one Steve page per call (`limit` 1 to 100, default 20) and return a `next` cursor.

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
| `product_stock_check` | `GET /product/{productNumber}/stock-check` |
| `product_draft_list` | `GET /product-draft` |
| `supplier_list`, `brand_list`, `manufacturer_list` | `GET /supplier`, `/brand`, `/manufacturer` |
| `product_unit_list`, `country_list`, `packaging_list` | `GET /product-unit`, `/country`, `/packaging` |
| `inbound_delivery_list` | `GET /inbound-delivery` |
| `inbound_delivery_get` | `GET /inbound-delivery/{inboundDeliveryNumber}` |
| `report_inventory_movements` | `GET /report/inventory-movements` |
| `report_clearing_orders` | `GET /report/clearing/orders` |
| `api_budget_status` | no request, or one `GET /order` per environment per session for the order count |

### Write tools

| Tool | Preview checks (read-only) | Confirm sends |
|---|---|---|
| `product_set_min_stock` | the product exists; shows the current value | `PATCH /product/{productNumber}` with `minAvailableStock` only, then reads the product back and reports before and after |
| `product_draft_create` | the input against the `newProductDraft` schema; no product and no pending draft with that number yet. `productTitle` is at most 230 characters (Steve appends the contents to it when it creates the product). `listPriceEUR` is required (0 is accepted): the spec marks it optional, but the sandbox refuses a draft without it | `POST /product-draft` |
| `product_draft_delete` | the draft exists; warns when it is not pending | `DELETE /product-draft/{productDraftId}` |
| `inbound_delivery_create` | the reference is new; the supplier (by number or name, as `supplier_list` shows it); every product is activated (a draft cannot be announced); warns when Steve lists a product with another supplier | `POST /inbound-delivery/{inboundDeliveryNumber}` |
| `inbound_delivery_cancel` | the delivery exists; warns when receiving has started | `POST /inbound-delivery/{inboundDeliveryNumber}/cancel` |
| `inbound_tracking_url_add` | the delivery exists and does not have the link yet; links with a user name or password are refused, and links are shown without a fragment or token-like query values | `POST /inbound-delivery/{inboundDeliveryNumber}/tracking-url` |
| `order_create` | the order number is new (one batched `GET /order` by number; a canceled number counts as taken); every product exists and can be ordered (warns when stock is short); the delivery address goes through the client's address normalizer and the preview shows it as Steve will get it (an invoice street must already fit in 35 characters); the delivery country is on Steve's list (`GET /country`), and what it needs is there: for a customs country a price on every item and `deliveryCosts`, a `customer.phone` where the country requires one, and the country's currency on every price; a requested delivery service exists; a desired shipping date must be a real calendar date | `POST /order/{orderNumber}`, then reads the order back |
| `order_cancel` | the order exists; shows its status and whether Steve still allows a cancel; says when it is already canceled | `POST /order/{orderNumber}/cancel`, then reads the order back (status, stock released) |
| `order_replace` | the order exists, has not shipped and is cancelable; no live replacement of it exists yet (see below); builds the new order (a copy plus your changes, with `orderNotes`), finds the next free number and lists the changes in plain words; then the same checks as `order_create`, so a destination Steve would refuse stops before anything is canceled | `POST /order/{orderNumber}/cancel`, read-backs until canceled, `POST /order/{newOrderNumber}`, read-back |

`product_draft_delete`, `inbound_delivery_cancel`, `order_cancel` and `order_replace` are marked destructive (`destructiveHint`); every write tool has `readOnlyHint: false`, so apps that ask before such tools run will ask.

There is no tool for roles or permissions.

**Orders are never changed in place.** A Steve order is immutable once created; no tool patches it. To change one, `order_replace`:

1. cancels it (`POST /order/{orderNumber}/cancel`),
2. reads it back, up to 5 times about 2 seconds apart, until Steve shows it `canceled` and every line canceled, which is how the order shows its stock reservation released (Steve's stock references do not name the order; a bundle line, which Steve marks with a canceled count of null, is skipped; any other line without both counts, a read-back without lines, or one that does not list every line of the preview with the same product and count (lines carry no stable id, so every line counts), is not released),
3. creates the new order under the next free number, `<number>-2`, `-3`, ... (a number ending in `-2` to `-99` continues its base's series when Steve has the base order), or `<number>-<suffix>` when you give `suffix` (a number of 53 or 54 characters leaves no room for a replacement number, so `order_replace` refuses it, unless it is in a series such as `<base>-2` with a free sibling of the same length),
4. reads the new order back.

- The new order is the old one copied (customer, both addresses, open lines with their prices, slip notes, references, delivery costs) plus your changes: `orderNotes` (required), any delivery address fields (`null` clears `nameLine2`, `streetNumber`, `district` or `provinceCode`), all lines (`items`, keeping known prices and titles), `deliveryCosts` (replacing the copied ones), a customer `phone` (for example where the new country requires one) and a delivery service. When the old order had a product on lines with different prices, give its price in `items` (likewise its title when the lines had different titles); the preview does not pick one, and it shows every price group of such a product. The "sticker" line Steve adds to every order by itself, a desired shipping date in the past, a delivery cost or item price that is not a complete gross or net price, a line without a product number, and Amazon references are not copied; the preview says so. Copied lines that repeat a product need explicit `items`, and a copy that `order_create` would refuse (for example an invoice address without a postal code) stops at the preview.
- **Finding a replacement.** Steve does not link a replacement to its original, so `order_replace` makes it findable without touching the old order: the new number is `<number>-<suffix>` (for a number in a series such as `X-2`, the next free sibling such as `X-3`), and its `orderNotes` end with the marker `[replaces order <number>]` (kept once if you wrote it yourself). `order_list` with `search` set to `<number>-` lists every order whose number contains it (Steve's search matches order numbers, not notes, and needs 2 characters, which a term ending in `-` always has); for a number in a series such as `X-2`, also search `X-`, where a sibling replacement `X-3` is listed. The marker in the notes of a listed order confirms what it replaces. Before it replaces anything, `order_replace` runs those searches itself and refuses while a live order numbered `<number>-...` (or listed by those searches and carrying the marker) exists, in the preview and again before the cancel. Replacements are found by number only: a replacement under an unrelated number is not found, even when its notes carry the marker, so where one may have been made by hand, check the Steve portal or the shop records before you create.
- Before the cancel, the confirm checks again that every product can still be ordered and that no replacement appeared, then reads the old order again and checks that it is listed, not canceled, not partly shipped, still cancelable (read after the product check, so the flag is fresh) and has the same open lines as at the preview, that the new number is free and that a copied desired shipping date has not passed; otherwise nothing is changed. If the copied date passes while the cancel runs, the new order is not sent (`replace_incomplete`). If Steve answers the cancel with "already canceled" (someone else canceled it in between), nothing is created either.
- **Locks.** An order write holds a lock file in `~/.steve-mcp/locks` (next to the audit log; folder 0700, files 0600), shared by every steve-mcp on this computer that uses the same folder (Claude Desktop and Claude Code, say). `order_create` locks its number; `order_replace` locks its new number and the order it replaces. Each contender writes its own file (`<key hash>.<process id>.<random>.lock`) and then lists the files of that key: files of processes that are gone are removed, and if a file of another running process is left, it removes its own file and answers `steve_conflict` without changing anything (two writes that start at the same moment may both back off; run it again). No file of a running process is ever removed by someone else, so a lock is held as long as its process runs, however long that is. The locks are released when the write ends, whatever the outcome (a release that fails is reported on stderr and does not change the answer). To clear a lock by hand, quit the app that holds it or delete its file. Another computer, or a person in the Steve portal, is not covered: if they create the same new number first, Steve answers `ORDER_ALREADY_EXISTS` and the replacement reports `replace_incomplete`.
- If the read-back shows the canceled order had partly shipped, the new order is not created: a full copy would send shipped goods twice. Wait until `order_get` lists every line of `details.originalLines` (the old order's lines with their ordered counts at the preview) with its ordered count and all its units canceled or delivered (its stock released; a bundle line, whose canceled count Steve leaves empty, counts through its component lines), then create only what did not ship.
- A canceled number is burned: it is never used again, and nothing is ever re-created under it.
- If Steve does not confirm the cancel, or the cancel went through but the order does not show canceled with its stock released within the checks, or the create then fails or is not confirmed, the answer is `replace_incomplete`. It says in capitals that the replacement is not finished, names the old order in `details.sourceOrderNumber` (`details.canceledOrderNumber` only once Steve showed it canceled), lists its lines with their ordered counts in `details.originalLines` (check that every one of them is listed with its ordered count and released before you create; a bundle line counts through its component lines), and gives the exact `order_create` input to finish by hand in `details.finishWith.input`; `details.finishWith.check` reminds to leave out a desired shipping date that has passed by then. `details.finishWith.input` carries the marker in its notes; finish under a number that starts with the old one. Before any `order_create`, look for another replacement of the old order (`order_list` with `search` set to `<number>-`, and `<base>-` for a series number, see above) and check with `order_get` that nothing of it shipped. When Steve did not confirm the create, or answered that the new number exists, the new order may already be there: check it with `order_get` first (a new order can take a few minutes to appear), and use another number only once it shows that order is not this replacement (no marker in its notes).
- Each step is written to the audit log (`step`: `cancel`, `cancel_check`, `create`, `read_back`) next to the usual line for the confirm.
- Steve picks the carrier itself. In the sandbox (2026-12-17) it ignored a requested delivery service and accepted unknown codes, so the tools check the code against `GET /delivery-service`, send it, warn that Steve may ignore it, and report what Steve chose. Put a carrier request in `orderNotes` when it matters. Any order note holds the order for a manual check (`examination`) before it ships.
- `order_cancel` maps Steve's conflicts: `ORDER_ALREADY_CANCELED` counts as done; `ORDER_NOT_CANCELABLE` and `ORDER_CANCELLATION_ALREADY_EXISTS` (a cancel waiting for niceshops to approve it by hand) answer `steve_conflict` with a plain message. `order_create` answers `already_exists` for `ORDER_ALREADY_EXISTS`, never a silent success.

How a write works:

1. **Preview.** Call the tool with `env` and its fields, without `confirmation_id`. It checks the input, runs the read-only checks above and answers with a plain-language summary, any warnings and a `confirmation_id`. Nothing changes in Steve. A production preview starts with a warning line.
2. **Confirm.** Call the same tool again with only `env` and that `confirmation_id`. It sends exactly the payload the preview checked, once.

- `env` is required on every write call; there is no default. A write to an environment without credentials fails before anything is sent.
- Every preview gets a fresh random `confirmation_id` (32 random bytes). It is kept in memory for 10 minutes and works once. An expired, used or unknown id, or one for another tool or environment, is refused (`confirmation_invalid`); run the preview again. Restarting the app forgets every pending preview. Previewing the same change again gives a new id; an id that was used stays refused.
- When the preview finds nothing to change (the value is already set, the link is already there), it says so and hands out no `confirmation_id`.
- When Steve does not confirm a write (a timeout, a lost connection or a server error), the answer is `steve_outcome_unknown` and names the read tool to check with. Such a write is never retried blindly; check first.
- Steve's documented conflicts get their own message: `already_exists` (draft, product, inbound delivery or order number taken), `steve_conflict` (for example `INBOUND_DELIVERY_NOT_CANCELABLE`, `AMBIGUOUS_INBOUND_DELIVERY`, `PRODUCT_DRAFT_NOT_DELETABLE`). Canceling a delivery Steve reports as already canceled counts as done. Failed pre-flight checks answer `preflight_failed`.
- Previews and confirms count against the request budget like any other call.

**Audit log.** Every confirm attempt is appended as one JSON line to `~/.steve-mcp/audit.jsonl` (or `STEVE_MCP_AUDIT_LOG`), created with file mode 0600 in a 0700 folder. An entry holds the time, environment, tool, the record changed (product number, draft id, inbound delivery number or order number), the `confirmation_id`, the step of a multi-step write, the outcome (`ok`, `rejected`, `outcome_unknown`, `failed`, `partial`, `confirmation_invalid`) and Steve's error codes. It never holds credentials, tokens, request bodies, Steve's messages or addresses. If the file cannot be written, the write still runs and a warning goes to stderr.

### Errors

Errors carry a stable `code` (`invalid_input`, `not_found`, `no_credentials`, `steve_auth_failed`, `steve_rate_limited`, `steve_unavailable`, `steve_rejected_request`, `steve_outcome_unknown`, `confirmation_invalid`, `preflight_failed`, `already_exists`, `steve_conflict`, `replace_incomplete`, ...) and a plain message. Tokens and upstream messages are never returned, with one exception: when Steve rejects a request (`steve_rejected_request`), its `errors[].code` and `errors[].message` are shown (up to 5, each cut to 200 characters), never the rest of the response body.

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
| `npm error 404` from npx | The package name is misspelled. Run `npm view steve-mcp version` to check. |
| Tool error `no_credentials` | The tool asked for an environment you did not configure. Add its set and restart the app. For a read tool you can also leave `env` empty; write tools always need it. |
| Tool error `steve_auth_failed` | Steve rejected the client ID or secret for that environment. Sandbox and production use different credentials. |
| Tool error `steve_rate_limited` | Wait for the time given in `retryAfterSeconds`, and check `api_budget_status`. |
| Tool error `confirmation_invalid` | The preview expired (10 minutes), was already confirmed, was for another environment or tool, or the app restarted. Run the preview again. |
| Tool error `steve_outcome_unknown` | Steve may or may not have applied the write. Check with the read tool the message names before doing anything else. |
| Tool error `replace_incomplete` | An `order_replace` stopped halfway: the old order is canceled (or its cancel was sent) and the new one was not created, or Steve did not confirm whether it was. Follow the message: when the outcome is unknown, check the new number with `order_get` first; only if it does not exist, and no other replacement of the old order exists and nothing of it shipped, call `order_create` with `details.finishWith.input`. Never reuse the old number. |
| Changed a setting but nothing happens | MCP apps read the configuration when they start the server: restart the app (or reload the server). |

## Development

Requires Node 22+ and pnpm 10. Every dependency, `@vrsttl/steve-api-client` included, comes from the public npm registry, so building and testing need no token and no `.npmrc`. The build bundles every dependency into `dist/steve-mcp.js`, so the published package has no runtime dependencies; `pnpm check:pack` proves it installs by installing the packed tarball with no npm config or token.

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
