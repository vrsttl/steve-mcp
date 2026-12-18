# Tool rubric

The product-judgment step of `.github/workflows/client-bump.yml` scores every Steve endpoint that a new `@vrsttl/steve-api-client` version adds or changes against this rubric. Owner decision 2026-12-17: the goal is true enablement of non-technical operators, so every YES is built automatically, destructive tools included, except the hard exclusions below.

## Hard exclusions (always NO, whatever the score)

1. **Role and permission management.** No tool for any `/auth` operation (roles, permissions, role identities, permission roles), read or write.
2. **Changing an existing order in place.** No tool for any write on an existing order other than creating a new order (`POST /order/{orderNumber}`) and cancelling one (`POST /order/{orderNumber}/cancel`). That rules out `PATCH /order/{orderNumber}` and every other `POST /order/{orderNumber}/...` (partial delivery, cancelling single items, reconsign, redact). Steve orders are immutable for us: a change is always cancel, verify the cancel, then create a new order with the next suffix and `orderNotes` (`order_replace` does exactly that).

The gate script `scripts/ci/rubric-gate.mjs` turns any YES on an excluded endpoint into a NO, and `test/tool-exclusions.test.ts` (run in CI and, from the trusted commit, after every tool build) fails if any tool calls an excluded endpoint or builds its path dynamically.

## Questions (answer every one, in `answers`)

| Key | Question | Values |
|---|---|---|
| `operator_value` | Does it help a non-technical operator (warehouse, customer service, purchasing) in their daily work? What would they ask Claude to do with it? | one or two sentences |
| `frequency` | How often would an operator need it? | `daily`, `weekly`, `monthly`, `rare` |
| `capability` | Is it a new capability, or a new field or filter on an existing tool? | `new` or `extend` |
| `tool` | The new tool name (snake_case, `<object>_<verb>`), or the existing tool it extends | string |
| `risk` | What can go wrong: data changed or deleted, money, customer impact, reversibility | `low`, `medium` or `high`, plus one sentence after a colon |
| `api_budget` | Steve requests per typical call, and whether it pages (niceshops caps us at about 10,000 + 100 x orders requests per 14 days) | one sentence |

## Decision

- **YES** when `operator_value` is concrete, `frequency` is `daily`, `weekly` or `monthly`, and the API cost of a typical call is bounded (paged reads are capped; no call fans out per item).
- **YES, extend** when `capability` is `extend`: add the field or filter to the existing tool instead of a new tool.
- **NO** when it only serves integrators or developers (shop setup, webhooks, auth), when an existing tool already answers the operator's question, when `frequency` is `rare` and the risk is `high`, or for a hard exclusion.
- Risk alone is never a NO: destructive endpoints are built when they pass the rubric (owner decision, "we want true enablement").

## What every built tool gets

- Read tools: `READ_ONLY` annotations, paging through the client helpers, an operator-facing description.
- Write tools (`src/tools/write.ts`): preview first, confirm with the exact payload hash (10-minute, single-use `confirmation_id`), an explicit `env` with no default, the production warning in every prod preview, an entry in the local audit log, `destructiveHint` where it deletes or cancels.
- Tests at 100% coverage (RED then GREEN commits), and a sandbox round trip (preview and, for writes the sandbox allows, confirm) before the PR.
- Steve calls only as `ctx.steve.api.METHOD('/literal/path', ...)`: `scripts/ci/tool-policy.mjs` rejects a computed or escaped-away method, a destructured method, the client (`.api`) used as a value, and a non-literal path.
- A PR whose body carries these answers. A NO is recorded in one issue per client release, closed as not planned.

## Judgment file format

Claude writes `/tmp/judgment.json`:

```json
{
  "endpoints": [
    {
      "operation": "GET /delivery/{deliveryNumber}/shipment",
      "decision": "yes",
      "answers": {
        "operator_value": "Customer service sees each parcel of a delivery with its tracking number.",
        "frequency": "daily",
        "capability": "extend",
        "tool": "delivery_list",
        "risk": "low: read only",
        "api_budget": "One request per delivery, no paging."
      },
      "reasoning": "Answers the most common customer question without a new tool."
    }
  ]
}
```
