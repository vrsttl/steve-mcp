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

  it('gives Claude only the sandbox credentials', () => {
    for (const s of allSteps(w).filter((x) => x.uses?.endsWith('/actions/claude-fix'))) {
      const secrets = [...JSON.stringify(s.with).matchAll(/secrets\.(\w+)/g)].map((m) => m[1])
      for (const name of secrets) {
        expect(name, s.name).toMatch(/^(CLAUDE_CODE_OAUTH_TOKEN|STEVE_CI_BOT_PAT|STEVE_SANDBOX_(CLIENT_ID|CLIENT_SECRET|SHOP_CODE))$/)
      }
      expect(s.env ?? {}, s.name).toEqual({})
    }
  })
})

describe('the claude-fix action', () => {
  const settingsStep = action.runs.steps.find((s) => s.name === 'Choose the permission set') as Step
  const claudeStep = action.runs.steps.find((s) => s.uses?.startsWith('anthropics/claude-code-action@')) as Step

  it('pins the model and the turn budget like the webshop', () => {
    expect(action.inputs.model.default).toBe('claude-opus-5-5')
    expect(action.inputs.max_turns.default).toBe('100')
  })

  it('denies merging, reviewing, force pushes, tags, publishing, the network and .github edits', () => {
    for (const rule of [
      'Bash(gh pr merge *)',
      'Bash(gh pr review *)',
      'Bash(gh api *merge*)',
      'Bash(gh api *-X*)',
      'Bash(gh api *mutation*)',
      'Bash(git push --force*)',
      'Bash(git tag *)',
      'Bash(gh release *)',
      'Bash(gh secret *)',
      'Bash(pnpm publish *)',
      'Bash(curl *)',
      'WebFetch',
      'Edit(.github/**)',
    ]) {
      expect(settingsStep.run, rule).toContain(`"${rule}"`)
    }
    expect(settingsStep.run).not.toContain('"Bash(gh api *)"')
  })

  it('passes only sandbox Steve variables to Claude', () => {
    const steveVars = Object.keys(claudeStep.env ?? {}).filter((k) => k.startsWith('STEVE_'))
    expect(steveVars.sort()).toEqual(['STEVE_SANDBOX_CLIENT_ID', 'STEVE_SANDBOX_CLIENT_SECRET', 'STEVE_SANDBOX_SHOP_CODE'])
  })
})

describe('client-bump.yml', () => {
  const w = wf('client-bump.yml')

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

  it('takes the rubric gate, the exclusion scan, the round-trip runner and the PR helper from the trusted commit', () => {
    expect(step(w.jobs.judge, 'Rubric gate (trusted commit)').run).toContain('git show "${GITHUB_SHA}:scripts/ci/rubric-gate.mjs"')
    for (const job of [w.jobs.bump, w.jobs.build]) {
      expect(step(job, 'Hard-exclusion scan (trusted commit)').run).toContain('git show "${GITHUB_SHA}:scripts/ci/tool-policy.mjs"')
      expect(step(job, 'Open the PR (trusted commit)').run).toContain('git show "${GITHUB_SHA}:.github/scripts/bot-open-pr.sh" | bash -s --')
    }
    expect(step(w.jobs.build, 'Sandbox round trip (trusted runner)').run).toContain(
      'git show "${GITHUB_SHA}:scripts/ci/sandbox-roundtrip.mjs"',
    )
  })

  it('scans for exclusions and workflow changes before anything is pushed, with no credentials for Claude', () => {
    for (const job of [w.jobs.bump, w.jobs.build]) {
      const names = (job.steps ?? []).map((s) => s.name)
      const push = names.indexOf('Push the branch')
      expect(push).toBeGreaterThanOrEqual(0)
      for (const guard of ['Reject workflow changes', 'Hard-exclusion scan (trusted commit)']) {
        const at = names.indexOf(guard)
        expect(at, guard).toBeGreaterThanOrEqual(0)
        expect(at, guard).toBeLessThan(push)
      }
      const checkout = (job.steps ?? []).find((s) => s.uses?.startsWith('actions/checkout@'))
      expect(checkout?.with?.['persist-credentials']).toBe(false)
    }
  })

  it('labels the PRs and escalates failed checks', () => {
    expect(step(w.jobs.bump, 'Open the PR (trusted commit)').run).toContain('--label client-bump --label steve-bot')
    const open = step(w.jobs.build, 'Open the PR (trusted commit)').run
    expect(open).toContain('--label tool-build --label steve-bot')
    expect(open).toMatch(/ROUNDTRIP_OUTCOME" != "success".*needs-human-review/s)
  })

  it('records every NO in one issue closed as not planned', () => {
    const run = step(w.jobs.decline, 'Open and close the judgment issue').run
    expect(run).toContain('--label tool-judgment')
    expect(run).toContain('gh issue close "$URL" --reason "not planned"')
    expect(w.jobs.decline.permissions).toEqual({ issues: 'write' })
  })

  it('builds one tool at a time, on the bump branch, only when the bump succeeded and not in a dry run', () => {
    expect(w.jobs.build.strategy?.['max-parallel']).toBe(1)
    expect(w.jobs.build.if).toMatch(/needs\.bump\.result == 'success'/)
    expect(w.jobs.build.if).toMatch(/dry_run != 'true'/)
  })

  it('gives the round trip only the sandbox credentials', () => {
    const env = step(w.jobs.build, 'Sandbox round trip (trusted runner)').env ?? {}
    expect(Object.values(env).map(String).sort()).toEqual([
      '${{ secrets.STEVE_SANDBOX_CLIENT_ID }}',
      '${{ secrets.STEVE_SANDBOX_CLIENT_SECRET }}',
      '${{ secrets.STEVE_SANDBOX_SHOP_CODE }}',
    ])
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

  it('takes the Claude action from main', () => {
    for (const s of allSteps(w)) if (s.uses?.startsWith('./')) expect(s.uses).toBe('./_loop/.github/actions/claude-fix')
  })
})
