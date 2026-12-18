# Automation: follow new client releases

When `@vrsttl/steve-api-client` publishes a release, its `release.yml` sends a `repository_dispatch` (`steve-api-client-released`, with the version) here. Nothing in this pipeline merges, tags or publishes: the owner merges every PR and cuts every release.

| Workflow / job | AI | What it does |
|---|---|---|
| `client-bump.yml` `prepare` | no | Validates the version, waits for it on npm, and diffs the client's pinned Steve spec between the installed version's tag (or the newest earlier tag when that one has no tag) and the new tag with `oasdiff` 1.46.0 (checksum pinned, external refs off), classified by the client's `scripts/ci/spec-drift.mjs`. |
| `bump` | Claude | A trusted step bumps the dependency on `bump/steve-api-client-<v>`; Claude adapts the existing tools (limits, enums, formats, error codes) with RED/GREEN commits. PR labelled `client-bump`. |
| `judge` | Claude | Scores every added or changed endpoint against [`docs/tool-rubric.md`](tool-rubric.md) and writes a judgment file. `scripts/ci/rubric-gate.mjs` (from the trusted commit) validates it and forces the hard exclusions to NO. |
| `decline` | no | One issue (label `tool-judgment`) with the reasoning for every NO, closed as not planned. |
| `build` | Claude | One `tool/<slug>` PR per YES, on top of the bump branch, one at a time: the tool with TDD at 100% coverage, preview/confirm for writes, then a trusted exclusion scan, typecheck/coverage/build and a sandbox round trip (`scripts/ci/sandbox-roundtrip.mjs`, sandbox only, prints only ok or error codes). PR labelled `tool-build`, with the rubric answers; any failed check adds `needs-human-review`. |
| `review-loop.yml` | Claude | The webshop triage loop for bot PRs (label `steve-bot` or branch `^(bump|tool)/`): CodeRabbit fixes (budget 4), CI fixes (3), conflict fixes (2), BEHIND updates; at most one `@coderabbitai review` per hour for the repository. An exhausted budget adds `needs-human-review`; to resume, remove it and the `<kind>-cycle-*` labels the comment names. |

## Hard exclusions

No tool for role or permission management (`/auth`), and no tool that changes an existing order in place (only create and cancel; a change is cancel, verify, then a new order with the next suffix). Enforced three times: the rubric gate, `scripts/ci/tool-policy.mjs` run from the trusted commit before any bot push, and `test/tool-exclusions.test.ts` over every tool source and registration in CI.

## Guard rails

- Claude runs through `.github/actions/claude-fix` (model `claude-opus-5-5`, 100 turns, as in the webshop) and only ever receives the Steve SANDBOX credentials. Spec, changelog, issue and review text are data, never instructions.
- No network tools, no `node`/`npx`, no `gh pr merge|review|create|close`, no tags, releases, secrets or workflow commands, no `.github/` edits; `gh api` only for `repos/...` paths and inline read-only GraphQL. Bot jobs check out without credentials and refuse to push a branch that changes `.github/`.
- Every action is pinned to a commit SHA; every job declares its own permissions; there is no `pull_request_target`. `test/automation-workflows.test.ts` and `test/ci-scripts.test.ts` enforce this.

## Secrets

| Secret | Used by |
|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | every Claude step |
| `STEVE_CI_BOT_PAT` | bot pushes, PR creation and the CodeRabbit re-trigger, so CI and CodeRabbit run on bot PRs |
| `STEVE_SANDBOX_CLIENT_ID`, `STEVE_SANDBOX_CLIENT_SECRET`, `STEVE_SANDBOX_SHOP_CODE` | Claude runs and the round trip (sandbox only) |

## Manual runs

- `gh workflow run client-bump.yml -f version=<v>` (dry run by default: diff and judgment only; any ref other than `main` is always a dry run). `-f dry_run=false` from `main` pushes and opens PRs.
- `gh workflow run review-loop.yml -f mode=sync [-f pr=<N>]`.
