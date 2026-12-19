# Automation: follow new client releases

When `@vrsttl/steve-api-client` publishes a release, its `release.yml` sends a `repository_dispatch` (`steve-api-client-released`, with the version) here. Nothing in this pipeline merges, tags or publishes: the owner merges every PR and cuts every release.

| Workflow / job | AI | What it does |
|---|---|---|
| `client-bump.yml` `prepare` | no | Validates the version, waits for it on npm, and diffs the client's pinned Steve spec between the installed version's tag (or the newest earlier tag when that one has no tag) and the new tag with `oasdiff` 1.46.0 (checksum pinned, external refs off), classified by the client's `scripts/ci/spec-drift.mjs`. |
| `bump` | only on failure | A trusted step bumps the dependency on `bump/steve-api-client-<v>`, then `.github/scripts/run-checks.sh` runs install, typecheck, test with coverage and build. All green: no Claude, `bump-publish` (trusted) pushes and opens the PR labelled `client-bump`. A failing check: Claude (12 turns) gets the tail of the failing output in `/tmp/bump-failure.log`, the checks run again on its commits, and the PR gets `needs-human-review` unless they pass. |
| `judge` | Claude | Never started for an empty endpoint list (job condition, plus a count step before Claude). Scores every added or changed endpoint against [`docs/tool-rubric.md`](tool-rubric.md) against the new release's types and writes a judgment file. `scripts/ci/rubric-gate.mjs` (from the trusted commit) validates it and forces the hard exclusions to NO. |
| `decline` | no | One issue (label `tool-judgment`) with the reasoning for every NO, closed as not planned. |
| `build` | Claude | One `tool/<version>/<slug>` branch per YES (the slug carries a hash of the exact operation), on top of the pushed bump, one at a time: the tool with TDD at 100% coverage, preview/confirm for writes, then typecheck/coverage/build of the committed tree and a sandbox round trip (`scripts/ci/sandbox-roundtrip.mjs`, sandbox only, prints only ok or error codes). `build-publish` (trusted) runs the exclusion scan, pushes and opens the PR labelled `tool-build`, with the rubric answers; any failed check adds `needs-human-review`. |
| `review-loop.yml` | Claude | The webshop triage loop for bot PRs (label `steve-bot` or branch `^(bump|tool)/`): CodeRabbit fixes (budget 4), CI fixes (3), conflict fixes (2), BEHIND updates; at most one `@coderabbitai review` per hour for the repository. An exhausted budget adds `needs-human-review`; to resume, remove it and the `<kind>-cycle-*` labels the comment names. |

## Hard exclusions

No tool for role or permission management (`/auth`), and no tool that changes an existing order in place (only create and cancel; a change is cancel, verify, then a new order with the next suffix). Enforced three times: the rubric gate, `scripts/ci/tool-policy.mjs` run by the trusted publisher on the committed tree before any bot push (client bump, tool build and review loop), and `test/tool-exclusions.test.ts` over every tool source and registration in CI.

## Guard rails

- **Claude never holds a write credential.** Every job that runs Claude (`.github/actions/claude-fix`, model `claude-opus-5-5` as in the webshop, set per call through `CLAUDE_MODEL`; turns per call: bump fix 12, judge 20, review-loop fixes 20, tool build 50; a short per-job system prompt names the exact files to read) checks out without persisted credentials and gets only a read-only `github.token`. It commits locally and writes reply, comment, report or escalation files under `/tmp/loop-out/`; a trusted step cleans them (only expected names, sandbox values redacted) before they are uploaded. In the review loop nothing is pushed when Claude failed.
- **Separate trusted publisher jobs** (`bump-publish`, `build-publish`, the review loop's `publish`; fresh runner, scripts from the triggering commit or `main`, never candidate code) receive the commits as a git bundle and, through `.github/actions/publish-candidate`, check that they extend the exact commit the authoring job started from and leave `.github/` alone, run the exclusion scan on the committed tree, and push with the bot PAT as a fast-forward with hooks disabled. The review loop's publisher re-reads the PR (still open, no `needs-human-review`) before pushing and before posting, and treats a branch that moved on meanwhile as a race. The `.github/` check covers every introduced commit, and the scan reads the committed blobs. Only then do they open PRs or post replies (only to actionable CodeRabbit threads), with sandbox values redacted and @mentions neutralised; round-trip output is reduced to the runner's own line format.
- Claude's allow list is exact: named pnpm scripts, local git (no push, tag, config or remote), read-only `gh pr view|diff|checks`, `gh run view`, `gh issue view`. No `gh api`, no network tools, no `node`/`npx`, no edits under `.github/` or `.git/`. Only the Steve SANDBOX credentials reach it. Spec, changelog, issue and review text are data, never instructions.
- Commands Claude runs (tests, installs) run under the action's subprocess scrub (`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1`, bubblewrap): credentials are removed from their environment and they cannot read the Claude token through `/proc`. Claude jobs get no OIDC token. A bundle whose commits contain a sandbox value is refused before upload.
- Accepted risk: the trusted round trip runs the built tool with the sandbox credentials in the build job; the sandbox holds test data only and no write credential is present.
- Every Claude run writes its turns and `total_cost_usd` (notional on the subscription token) to the job summary (`.github/scripts/claude-usage.sh`).
- Real client-bump runs queue one after another; dry runs (and every run off `main`) get their own group and push nothing.
- Every action is pinned to a commit SHA; every job declares its own permissions; there is no `pull_request_target`. `test/automation-workflows.test.ts`, `test/ci-scripts.test.ts` and `test/publish-candidate.test.ts` enforce this.

## Secrets

| Secret | Used by |
|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | every Claude step |
| `STEVE_CI_BOT_PAT` | never passed to Claude. Used by the trusted publisher and guard jobs (bot pushes, PR creation, replies, labels, the CodeRabbit re-trigger) and, inside a review-loop Claude job, only by the review, CI and conflict re-checks that finish before Claude starts, so CI and CodeRabbit run on bot PRs |
| `STEVE_SANDBOX_CLIENT_ID`, `STEVE_SANDBOX_CLIENT_SECRET`, `STEVE_SANDBOX_SHOP_CODE` | Claude runs and the round trip (sandbox only) |

## Manual runs

- `gh workflow run client-bump.yml -f version=<v>` (dry run by default: diff and judgment only; any ref other than `main` is always a dry run). `-f dry_run=false` from `main` pushes and opens PRs.
- `gh workflow run review-loop.yml -f mode=sync [-f pr=<N>]`.
