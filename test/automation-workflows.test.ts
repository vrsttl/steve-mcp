/**
 * The automation workflows (client-bump.yml, review-loop.yml): pinned actions, least privilege,
 * no pull_request_target, only sandbox credentials near Claude, nothing that merges, approves,
 * tags or publishes, and the rubric gate, the exclusion scan, the round-trip runner and the PR
 * helper always taken from the trusted commit.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

interface Step {
  name?: string
  if?: string
  uses?: string
  run?: string
  with?: Record<string, unknown>
  env?: Record<string, unknown>
}
interface Job {
  permissions?: unknown
  steps?: Step[]
  if?: string
  strategy?: { 'max-parallel'?: number }
  env?: Record<string, string>
}
interface Workflow {
  on: Record<string, unknown>
  permissions?: unknown
  jobs: Record<string, Job>
}

const root = join(import.meta.dirname, '..')
const wfDir = join(root, '.github', 'workflows')
const files = readdirSync(wfDir).filter((f) => /\.ya?ml$/.test(f))
const raw = (f: string) => readFileSync(join(wfDir, f), 'utf8')
const wf = (f: string) => parse(raw(f)) as Workflow
const action = parse(readFileSync(join(root, '.github', 'actions', 'claude-fix', 'action.yml'), 'utf8')) as {
  inputs: Record<string, { default?: string }>
  runs: { steps: Step[] }
}
const AUTOMATION = ['client-bump.yml', 'review-loop.yml']
const allSteps = (w: Workflow) => Object.values(w.jobs).flatMap((j) => j.steps ?? [])
function step(job: Job, name: string): Step {
  const found = (job.steps ?? []).find((s) => s.name === name)
  expect(found, name).toBeDefined()
  return found as Step
}

describe('every workflow', () => {
  it.each(files)('%s pins third-party actions to a full commit SHA', (f) => {
    const uses = allSteps(wf(f)).flatMap((s) => (s.uses && !s.uses.startsWith('./') ? [s.uses] : []))
    for (const ref of uses) expect(ref, `${f}: ${ref}`).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/)
  })

  it.each(files)('%s never uses pull_request_target', (f) => {
    expect(Object.keys(wf(f).on)).not.toContain('pull_request_target')
  })

  it.each(files)('%s never reads production Steve credentials', (f) => {
    expect(raw(f)).not.toMatch(/STEVE_LIVE|STEVE_PROD|prod_client|live_client/i)
  })
})

describe.each(AUTOMATION)('%s', (f) => {
  const w = wf(f)

  it('grants nothing at the top level and declares permissions per job', () => {
    expect(w.permissions).toEqual({})
    for (const [name, job] of Object.entries(w.jobs)) expect(job.permissions, name).toBeTypeOf('object')
  })

  it('never merges, approves, tags, releases or resolves', () => {
    const runs = allSteps(w).map((s) => s.run ?? '').join('\n')
    expect(runs).not.toMatch(/gh pr merge|gh pr review|--approve|git tag|gh release|npm publish|pnpm publish/)
    expect(runs).not.toMatch(/@coderabbitai (resolve|approve)/)
  })

  it('gives Claude only the sandbox credentials and a read-only token', () => {
    for (const s of allSteps(w).filter((x) => x.uses?.endsWith('/actions/claude-fix'))) {
      const secrets = [...JSON.stringify(s.with).matchAll(/secrets\.(\w+)/g)].map((m) => m[1])
      for (const name of secrets) {
        expect(name, s.name).toMatch(/^(CLAUDE_CODE_OAUTH_TOKEN|STEVE_SANDBOX_(CLIENT_ID|CLIENT_SECRET|SHOP_CODE))$/)
      }
      expect(s.with?.github_token, s.name).toBe('${{ github.token }}')
      expect(s.env ?? {}, s.name).toEqual({})
    }
  })

  it('keeps the bot PAT out of every job that runs Claude, and persists no credentials there', () => {
    for (const [name, job] of Object.entries(w.jobs)) {
      const steps = job.steps ?? []
      const at = steps.findIndex((x) => x.uses?.endsWith('/actions/claude-fix'))
      if (at < 0) continue
      for (const c of steps.filter((x) => x.uses?.startsWith('actions/checkout@'))) {
        expect(c.with?.['persist-credentials'], name).toBe(false)
      }
      for (const x of steps.slice(at)) expect(JSON.stringify(x), `${name}: ${x.name}`).not.toContain('STEVE_CI_BOT_PAT')
    }
  })
})

describe('jobs that run Claude', () => {
  it.each(AUTOMATION)('%s gives them no OIDC token (claude-fix always gets github_token)', (f) => {
    for (const [name, job] of Object.entries(wf(f).jobs)) {
      if (!(job.steps ?? []).some((x) => x.uses?.endsWith('/actions/claude-fix'))) continue
      expect(JSON.stringify(job.permissions), `${f}: ${name}`).not.toContain('id-token')
    }
  })
})

describe('the claude-fix action', () => {
  const settingsStep = action.runs.steps.find((s) => s.name === 'Choose the permission set') as Step
  const claudeStep = action.runs.steps.find((s) => s.uses?.startsWith('anthropics/claude-code-action@')) as Step

  it('pins the model like the webshop and keeps a tight default turn budget', () => {
    expect(action.inputs.model.default).toBe('claude-opus-5-5')
    expect(action.inputs.max_turns.default).toBe('20')
  })

  it("appends the caller's system prompt and logs every run's turns and cost to the job summary", () => {
    expect(claudeStep.env?.APPEND_SYSTEM_PROMPT).toBe('${{ inputs.system_prompt }}')
    const usage = action.runs.steps.find((s) => s.name === 'Log the Claude usage') as Step
    expect(usage.if).toBe("always() && steps.claude.outcome != 'skipped'")
    expect(usage.run).toBe('bash -c "$(base64 -d <<<"$USAGE_SCRIPT")" claude-usage.sh "$EXECUTION_FILE"')
    expect(usage.env?.EXECUTION_FILE).toBe('${{ steps.claude.outputs.execution_file }}')
    // The logger's text is kept in a step output before Claude starts, so Claude cannot change what runs.
    expect(usage.env?.USAGE_SCRIPT).toBe('${{ steps.usage_script.outputs.b64 }}')
    const keep = action.runs.steps.find((s) => s.name === 'Keep the usage logger') as Step
    expect(keep.run).toContain('base64 -w0 "${GITHUB_ACTION_PATH}/../../scripts/claude-usage.sh"')
    expect(action.runs.steps.indexOf(keep)).toBeLessThan(action.runs.steps.indexOf(claudeStep))
    expect(action.runs.steps.indexOf(usage)).toBeGreaterThan(action.runs.steps.indexOf(claudeStep))
  })

  it('denies pushing, every gh write, tags, publishing, the network and .github edits', () => {
    for (const rule of [
      'Bash(git push*)',
      'Bash(git tag*)',
      'Bash(gh api*)',
      'Bash(gh pr merge*)',
      'Bash(gh pr review*)',
      'Bash(gh pr comment*)',
      'Bash(gh release*)',
      'Bash(gh secret*)',
      'Bash(pnpm publish*)',
      'Bash(curl *)',
      'WebFetch',
      'Edit(.github/**)',
    ]) {
      expect(settingsStep.run, rule).toContain(`"${rule}"`)
    }
  })

  it('loads only user settings and keeps Claude out of every settings file', () => {
    expect(String(claudeStep.with?.claude_args)).toContain('--setting-sources user')
    for (const rule of ['Edit(.claude/**)', 'Write(.claude/**)', 'Edit(~/.claude/**)', 'Write(~/.claude/**)']) {
      expect(settingsStep.run, rule).toContain(`"${rule}"`)
    }
  })

  it('isolates commands Claude runs from the Claude token (subprocess scrub with bubblewrap)', () => {
    expect(claudeStep.env?.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB).toBe('1')
    const install = action.runs.steps.find((x) => x.name === 'Install subprocess isolation')
    expect(install?.run).toContain('bubblewrap socat')
    expect(action.runs.steps.indexOf(install as Step)).toBeLessThan(action.runs.steps.indexOf(claudeStep))
  })

  it('passes only sandbox Steve variables to Claude', () => {
    const steveVars = Object.keys(claudeStep.env ?? {}).filter((k) => k.startsWith('STEVE_'))
    expect(steveVars.sort()).toEqual(['STEVE_SANDBOX_CLIENT_ID', 'STEVE_SANDBOX_CLIENT_SECRET', 'STEVE_SANDBOX_SHOP_CODE'])
  })
})

describe('every Claude call', () => {
  const BUDGET: Record<string, Record<string, string>> = {
    'client-bump.yml': { bump: '12', judge: '20', build: '50' },
    'review-loop.yml': { 'review-fix': '20', 'ci-fix': '20', 'conflict-fix': '20' },
  }

  it.each(AUTOMATION)('%s sets the pinned model, its own turn budget and a system prompt naming the files', (f) => {
    const w = wf(f) as Workflow & { env: Record<string, string> }
    expect(w.env.CLAUDE_MODEL).toBe('claude-opus-5-5')
    const seen: Record<string, string> = {}
    for (const [name, job] of Object.entries(w.jobs)) {
      for (const s of (job.steps ?? []).filter((x) => x.uses?.endsWith('/actions/claude-fix'))) {
        expect(s.with?.model, name).toBe('${{ env.CLAUDE_MODEL }}')
        expect(String(s.with?.system_prompt ?? '').trim().length, name).toBeGreaterThan(40)
        seen[name] = String(s.with?.max_turns)
      }
    }
    expect(seen).toEqual(BUDGET[f])
  })
})

describe('client-bump.yml', () => {
  const w = wf('client-bump.yml')

  it('opens the bump PR without Claude when the checks pass, and gives Claude only the failing output', () => {
    const names = (w.jobs.bump.steps ?? []).map((x) => x.name)
    const verify = step(w.jobs.bump, 'Check the bump (no AI)')
    expect(verify.run).toContain('bash .github/scripts/run-checks.sh')
    for (const c of ['pnpm install --frozen-lockfile', 'pnpm typecheck', 'pnpm test:coverage', 'pnpm build']) {
      expect(verify.run, c).toContain(`'${c}'`)
    }
    const claude = step(w.jobs.bump, 'Fix the failing check (Claude)')
    expect(claude.if).toBe("steps.branch.outputs.exists == 'false' && steps.verify.outcome == 'failure'")
    expect(String(claude.with?.prompt)).toContain('/tmp/bump-failure.log')
    expect(step(w.jobs.bump, 'Check again after Claude').run).toContain('git show "${GITHUB_SHA}:.github/scripts/run-checks.sh"')
    // Files Claude's run leaves behind (even git-excluded ones such as a stray .npmrc) never reach the checks.
    expect(step(w.jobs.bump, 'Check again after Claude').run).toContain('git clean -fdxq -e node_modules/')
    expect(step(w.jobs.build, 'Discard uncommitted changes').run).toContain('git clean -fdxq -e node_modules/')
    const order = ['Bump the dependency', 'Check the bump (no AI)', 'Fix the failing check (Claude)', 'Check again after Claude'].map((n) =>
      names.indexOf(n),
    )
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    const open = step(w.jobs['bump-publish'], 'Open the PR (trusted commit)').run
    expect(open).toMatch(/"\$VERIFIED" != "true".*needs-human-review/s)
  })

  it('starts the judge only for a non-empty endpoint list', () => {
    expect(w.jobs.judge.if).toContain("needs.prepare.outputs.candidates != '0'")
    expect(step(w.jobs.judge, 'Count the candidates (no AI)').run).toContain('(.endpoints.added + .endpoints.changed) | unique | length')
    expect(step(w.jobs.judge, 'Judge the endpoints').if).toBe("steps.count.outputs.n != '0'")
    const outputs = (w.jobs.judge as unknown as { outputs: Record<string, string> }).outputs
    expect(outputs.build_count).toBe("${{ steps.gate.outputs.build_count || '0' }}")
    expect(outputs.decline_count).toBe("${{ steps.gate.outputs.decline_count || '0' }}")
  })

  it('runs on the client release dispatch and on demand, dry run by default and off main', () => {
    expect(w.on.repository_dispatch).toEqual({ types: ['steve-api-client-released'] })
    expect((w.on.workflow_dispatch as { inputs: Record<string, { default: unknown }> }).inputs.dry_run.default).toBe(true)
    expect(raw('client-bump.yml')).toMatch(/github\.ref != 'refs\/heads\/main'/)
  })

  it('validates the version and pins oasdiff by checksum', () => {
    expect(step(w.jobs.prepare, 'Resolve versions').run).toContain('^[0-9]+\\.[0-9]+\\.[0-9]+$')
    expect(raw('client-bump.yml')).toMatch(/OASDIFF_SHA256: [0-9a-f]{64}/)
    expect(raw('client-bump.yml')).toMatch(/--allow-external-refs=false/)
  })

  it('takes the rubric gate and the round-trip runner from the trusted commit', () => {
    expect(step(w.jobs.judge, 'Rubric gate (trusted commit)').run).toContain('git show "${GITHUB_SHA}:scripts/ci/rubric-gate.mjs"')
    expect(step(w.jobs.build, 'Start the branch').run).toContain('git show "${GITHUB_SHA}:scripts/ci/sandbox-roundtrip.mjs"')
  })

  it('pushes only from the trusted publish jobs, after the .github check and the exclusion scan', () => {
    for (const name of ['bump-publish', 'build-publish']) {
      const job = w.jobs[name]
      expect(job.steps?.[0].with?.ref, name).toBe('${{ github.sha }}')
      const push = step(job, 'Validate and push')
      expect(push.uses).toBe('./.github/actions/publish-candidate')
      expect(push.with?.scan).toBe('node scripts/ci/tool-policy.mjs')
      expect(push.with?.scan_subdir).toBe('src')
      expect(step(job, 'Open the PR (trusted commit)').run).toContain('bash .github/scripts/bot-open-pr.sh')
    }
    expect(JSON.stringify(w.jobs.bump)).not.toContain('STEVE_CI_BOT_PAT')
    expect(JSON.stringify(w.jobs.build)).not.toContain('STEVE_CI_BOT_PAT')
  })

  it('labels the PRs and escalates failed checks', () => {
    expect(step(w.jobs['bump-publish'], 'Open the PR (trusted commit)').run).toContain('--label client-bump --label steve-bot')
    const open = step(w.jobs['build-publish'], 'Open the PR (trusted commit)').run
    expect(open).toContain('--label tool-build --label steve-bot')
    expect(open).toMatch(/ROUNDTRIP" != "success".*needs-human-review/s)
  })

  it('records every NO in one issue closed as not planned', () => {
    const run = step(w.jobs.decline, 'Open and close the judgment issue').run
    expect(run).toContain('--label tool-judgment')
    expect(run).toContain('gh issue close "$URL" --reason "not planned"')
    expect(w.jobs.decline.permissions).toEqual({ issues: 'write' })
  })

  it('builds and publishes one tool at a time, on the pushed bump, only when the bump was published and not in a dry run', () => {
    for (const name of ['build', 'build-publish']) {
      const job = w.jobs[name]
      expect(job.strategy?.['max-parallel'], name).toBe(1)
      expect(job.if, name).toMatch(/needs\.bump-publish\.result == 'success'/)
      expect(job.if, name).toMatch(/dry_run != 'true'/)
    }
    expect(w.jobs.build.steps?.find((x) => x.uses?.startsWith('actions/checkout@'))?.with?.ref).toBe('${{ env.BASE_HEAD }}')
    expect(step(w.jobs['build-publish'], 'Validate and push').with?.expected_base).toBe('${{ env.BASE_HEAD }}')
  })

  it('gives the round trip only the sandbox credentials', () => {
    const env = step(w.jobs.build, 'Sandbox round trip').env ?? {}
    expect(Object.values(env).map(String).sort()).toEqual([
      '${{ secrets.STEVE_SANDBOX_CLIENT_ID }}',
      '${{ secrets.STEVE_SANDBOX_CLIENT_SECRET }}',
      '${{ secrets.STEVE_SANDBOX_SHOP_CODE }}',
    ])
  })

  it('cleans Claude text before upload and takes check results only from trusted steps', () => {
    for (const name of ['bump', 'build']) {
      const bundle = w.jobs[name].steps?.find((x) => x.name?.startsWith('Bundle the commits'))
      expect(bundle?.run, name).toContain('stage-out.sh" /tmp/loop-out')
      expect(bundle?.run, name).toContain('rm -f "${OUT}/out/checks.txt" "${OUT}/out/roundtrip.txt"')
    }
  })

  it('builds only after a successful judgment, resumes PRs for pushed tool branches, and stops on a raced bump branch', () => {
    for (const name of ['build', 'build-publish']) expect(w.jobs[name].if, name).toMatch(/needs\.judge\.result == 'success'/)
    expect(step(w.jobs['build-publish'], 'Open the PR (trusted commit)').if).toBe(
      "steps.push.outputs.pushed == 'true' || steps.existing.outputs.found == 'true'",
    )
    expect(step(w.jobs['bump-publish'], 'Resolve the bump head').run).toContain('if [ "$STALE" = "true" ]; then')
  })

  it('names every tool branch, artifact and body by the release-scoped identity from the gate', () => {
    const text = raw('client-bump.yml')
    expect(text).not.toMatch(/tool\/\$\{SLUG\}|tool\/\$\{\{ matrix\.entry\.slug \}\}/)
    expect(w.jobs.build.env?.BRANCH).toBe('${{ matrix.entry.branch }}')
    expect(w.jobs['build-publish'].env?.BRANCH).toBe('${{ matrix.entry.branch }}')
    expect(step(w.jobs['build-publish'], 'Validate and push').with?.branch).toBe('${{ env.BRANCH }}')
  })

  it('queues real runs and keeps dry runs in their own group', () => {
    const c = (w as unknown as { concurrency: { group: string; queue: string } }).concurrency
    expect(c.group).toContain("format('client-bump-dry-{0}', github.run_id)")
    expect(c.queue).toBe('max')
  })

  it('bumps to the exact released version and judges against its types', () => {
    expect(step(w.jobs.bump, 'Bump the dependency').run).toContain('pnpm add -D "${CLIENT_PACKAGE}@${VERSION}"')
    expect(step(w.jobs.judge, "Fetch the new client's types").run).toContain('--ignore-scripts')
  })
})

describe('review-loop.yml', () => {
  const w = wf('review-loop.yml')

  it('drives bump and tool PRs', () => {
    expect(raw('review-loop.yml')).toContain('LOOP_LABEL: steve-bot')
    expect(raw('review-loop.yml')).toContain("LOOP_BRANCH_RE: '^(bump|tool)/'")
  })

  it('reacts to CodeRabbit reviews, failed CI and main pushes, plus an hourly sweep', () => {
    expect(Object.keys(w.on).sort()).toEqual(['pull_request_review', 'push', 'schedule', 'workflow_dispatch', 'workflow_run'])
  })

  it('takes its scripts and actions from main', () => {
    for (const job of Object.values(w.jobs)) {
      const checkout = (job.steps ?? []).find((x) => x.uses?.startsWith('actions/checkout@'))
      for (const s of job.steps ?? []) {
        if (s.uses === './_loop/.github/actions/claude-fix') continue
        if (s.uses?.startsWith('./') || (s.run?.includes('.github/scripts/') && !s.run.includes('_loop/'))) {
          expect(checkout?.with?.ref, s.name).toBe('main')
        }
      }
    }
  })

  it('publishes nothing when Claude failed, and re-reads the PR before pushing and before posting', () => {
    const names = (w.jobs.publish.steps ?? []).map((x) => x.name)
    const order = [
      'Stop when Claude failed',
      'Check the PR is still open and not stopped (before pushing)',
      'Validate and push',
      'Check the PR is still open and not stopped (before posting)',
      'Post replies and comments, check progress',
    ].map((n) => names.indexOf(n))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it("publishes nothing when Claude asks for a human, and escalates with Claude's reason", () => {
    const steps = w.jobs.publish.steps ?? []
    const asked = steps.find((x) => x.name === 'Escalate when Claude asked for a human')
    expect(asked?.if).toBeUndefined()
    expect(asked?.run).toContain('--escalate "Claude asked for a human: ')
    expect(steps.find((x) => x.name === 'Check the PR is still open and not stopped (before pushing)')?.if).toBe(
      "steps.asked.outputs.asked == 'false'",
    )
  })

  it('refunds the cycle when the head or the base moved before Claude started', () => {
    const conflict = w.jobs['conflict-fix'].steps?.find((x) => x.name === 'Record the starting commit')
    expect(conflict?.run).toContain('read -r REMOTE LIVE_BASE < <(gh api')
    for (const name of ['review-fix', 'conflict-fix']) {
      const rec = w.jobs[name].steps?.find((x) => x.name === 'Record the starting commit')
      expect(rec?.run, name).toContain('labels/${REFUND_LABEL}')
    }
  })

  it('reports a failure only for the head the run worked on or pushed', () => {
    const handler = w.jobs.publish.steps?.find((x) => x.name === 'Handle failure')
    expect(handler?.run).toContain('if [ "$NOW" != "$EXPECTED" ]; then')
    // A failed preparation leaves BEFORE empty; the attempt head still identifies the run.
    expect(handler?.run).toContain('EXPECTED="${BEFORE:-$ATTEMPT}"')
    for (const name of ['review-fix', 'ci-fix', 'conflict-fix']) {
      const rec = w.jobs[name].steps?.find((x) => x.name === 'Record the starting commit')
      expect(rec?.run?.split('\n')[2], name).toMatch(/^echo "attempt=/)
    }
  })

  it('never pushes a sync onto a PR retargeted while it was written', () => {
    const check = w.jobs.publish.steps?.find((x) => x.name === 'Check the PR is still open and not stopped (before pushing)')
    expect((check as { env?: Record<string, string> } | undefined)?.env?.EXPECTED_BASE_REF).toBe(
      "${{ env.KIND == 'conflict' && env.BASE_REF || '' }}",
    )
  })

  it('treats a PR head that moved before Claude started as a race, not a failure', () => {
    for (const name of ['review-fix', 'conflict-fix']) {
      const job = w.jobs[name] as unknown as { outputs: Record<string, string>; steps: { name?: string; run?: string }[] }
      expect(job.outputs.ran, name).toContain("steps.before.outputs.stale != 'true'")
      expect(job.steps.find((x) => x.name === 'Record the starting commit')?.run, name).toContain('stale=true')
    }
  })

  it('cleans Claude text before it is uploaded', () => {
    for (const name of ['review-fix', 'ci-fix', 'conflict-fix']) {
      const bundle = w.jobs[name].steps?.find((x) => x.name === "Bundle the commits and Claude's files")
      expect(bundle?.run, name).toContain('stage-out.sh /tmp/loop-out')
    }
  })

  it('scans every bot push for excluded endpoints', () => {
    expect(raw('review-loop.yml')).toContain('SCAN: node scripts/ci/tool-policy.mjs')
  })
})
