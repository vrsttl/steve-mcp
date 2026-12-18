/**
 * The review-loop and PR-opening scripts in .github/scripts, run against a fake `gh`.
 * They must never merge, approve or resolve, must stop at their budgets, and may re-trigger
 * CodeRabbit at most once per hour for the whole repository.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  NOW_EPOCH,
  guardBudgetUsed,
  guardCombinedCap,
  guardEscalated,
  guardNotLoop,
  guardThreeReviews,
  openPrClosed,
  openPrExisting,
  openPrNew,
  openPrNothingAhead,
  sweepRules,
  type GhRule,
  eligibleClosed,
  eligibleOpen,
  eligibleRetargeted,
  eligibleStopped,
} from './fixtures/ci-scripts.fixture.js'

const root = join(import.meta.dirname, '..')
const scripts = join(root, '.github', 'scripts')

function run(script: string, args: string[], rules: GhRule[], env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-gh-'))
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nexec node ${JSON.stringify(join(root, 'test', 'helpers', 'fake-gh.mjs'))} "$@"\n`)
  chmodSync(join(bin, 'gh'), 0o755)
  writeFileSync(join(dir, 'rules.json'), JSON.stringify(rules))
  writeFileSync(join(dir, 'log'), '')
  const result = spawnSync('bash', [join(scripts, script), ...args], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: dir,
      GH_REPO: 'o/r',
      LOOP_LABEL: 'spec-drift',
      LOOP_BRANCH_RE: '^spec/v',
      DRY_RUN: '1',
      FAKE_GH_RULES: join(dir, 'rules.json'),
      FAKE_GH_LOG: join(dir, 'log'),
      ...env,
    },
  })
  const calls = readFileSync(join(dir, 'log'), 'utf8').split('\n').filter(Boolean)
  return { status: result.status, out: result.stdout + result.stderr, calls }
}

const outputs = (out: string) =>
  Object.fromEntries([...out.matchAll(/^output: (\w+)=(.*)$/gm)].map((m) => [m[1], m[2]]))

describe('loop-guard.sh', () => {
  it('skips a PR that is neither labelled nor on a bot branch, without touching it', () => {
    const r = run('loop-guard.sh', ['7'], guardNotLoop)
    expect(outputs(r.out)).toMatchObject({ is_loop: 'false', skip: 'true', reason: 'not-loop' })
    expect(r.out).not.toContain('DRY_RUN')
  })

  it('stops on needs-human-review', () => {
    const r = run('loop-guard.sh', ['7', '--increment', 'review'], guardEscalated)
    expect(outputs(r.out)).toMatchObject({ skip: 'true', reason: 'needs-human-review' })
    expect(r.out).not.toContain('review-cycle-')
  })

  it('self-heals the label and takes the cycle above the highest one', () => {
    const r = run('loop-guard.sh', ['7', '--increment', 'review'], guardThreeReviews)
    expect(outputs(r.out)).toMatchObject({ is_loop: 'true', skip: 'false', cycle: '4' })
    expect(r.out).toContain('labels[]=spec-drift')
    expect(r.out).toContain('labels[]=review-cycle-4')
  })

  it('escalates when the review budget is used up', () => {
    const r = run('loop-guard.sh', ['7', '--increment', 'review'], guardBudgetUsed)
    expect(outputs(r.out)).toMatchObject({ skip: 'true', reason: 'escalated' })
    expect(r.out).toContain('labels[]=needs-human-review')
    expect(r.out).toContain('review cycle budget exhausted (4/4)')
    expect(r.out).toContain('remove `needs-human-review` and the `review-cycle-*` labels')
  })

  it('escalates when the combined budget is used up', () => {
    const r = run('loop-guard.sh', ['7', '--increment', 'review'], guardCombinedCap)
    expect(outputs(r.out)).toMatchObject({ reason: 'escalated' })
    expect(r.out).toContain('combined cycle budget exhausted (9/9)')
    expect(r.out).toContain('the `review-cycle-*`, `ci-cycle-*` and `sync-cycle-*` labels')
  })

  it('does not stop a PR at the cap on a plain check (its last reserved attempt may still run)', () => {
    const r = run('loop-guard.sh', ['7'], guardCombinedCap)
    expect(outputs(r.out)).toMatchObject({ skip: 'false' })
    expect(r.out).not.toContain('labels[]=needs-human-review')
  })

  it('never merges, approves or touches auto-merge', () => {
    const expected = [
      [guardThreeReviews, { skip: 'false', reason: 'ok', cycle: '1' }],
      [guardBudgetUsed, { skip: 'false', reason: 'ok', cycle: '1' }],
      [guardCombinedCap, { skip: 'true', reason: 'escalated' }],
    ] as const
    for (const [rules, outcome] of expected) {
      const r = run('loop-guard.sh', ['7', '--increment', 'ci'], rules)
      expect(r.status).toBe(0)
      expect(outputs(r.out)).toMatchObject({ is_loop: 'true', ...outcome })
      expect(r.out).not.toMatch(/pr merge|--auto|--approve|pr review/)
    }
  })

  it('rejects bad arguments', () => {
    expect(run('loop-guard.sh', ['x'], []).status).toBe(2)
    expect(run('loop-guard.sh', ['7', '--increment', 'sonar'], []).status).toBe(2)
  })
})

describe('loop-review-sweep.sh', () => {
  const env = { NOW_EPOCH }

  it('does nothing when the threads are answered and CodeRabbit reviewed the head', () => {
    const r = run('loop-review-sweep.sh', ['7'], sweepRules({ threads: 0, reviewedHead: true, pushedAt: '2026-12-18T08:00:00Z' }), env)
    expect(outputs(r.out)).toMatchObject({ review_dispatch: 'no-work', coderabbit_retrigger: 'reviewed' })
  })

  it('dispatches the review handler for unanswered threads', () => {
    const r = run('loop-review-sweep.sh', ['7'], sweepRules({ threads: 2, reviewedHead: true, pushedAt: '2026-12-18T08:00:00Z' }), env)
    expect(outputs(r.out).review_dispatch).toBe('dispatched')
    expect(r.out).toContain('DRY_RUN: gh workflow run review-loop.yml --ref main -f mode=review -f pr=7')
  })

  it('does not dispatch while a review run for the PR is in flight', () => {
    const r = run(
      'loop-review-sweep.sh',
      ['7'],
      sweepRules({ threads: 2, runsInFlight: 1, reviewedHead: true, pushedAt: '2026-12-18T08:00:00Z' }),
      env,
    )
    expect(outputs(r.out).review_dispatch).toBe('in-flight')
  })

  it('re-triggers CodeRabbit for an unreviewed head after 30 minutes', () => {
    const r = run('loop-review-sweep.sh', ['7'], sweepRules({ threads: 0, reviewedHead: false, pushedAt: '2026-12-18T09:00:00Z' }), env)
    expect(outputs(r.out).coderabbit_retrigger).toBe('posted')
    expect(r.out).toContain("DRY_RUN: gh pr comment 7 --body '@coderabbitai review'")
  })

  it('waits while no workflow run has seen the head yet', () => {
    const r = run('loop-review-sweep.sh', ['7'], sweepRules({ threads: 0, reviewedHead: false, pushedAt: '' }), env)
    expect(outputs(r.out).coderabbit_retrigger).toBe('recent-push')
  })

  it('waits while the push is younger than 30 minutes', () => {
    const r = run('loop-review-sweep.sh', ['7'], sweepRules({ threads: 0, reviewedHead: false, pushedAt: '2026-12-18T09:45:00Z' }), env)
    expect(outputs(r.out).coderabbit_retrigger).toBe('recent-push')
  })

  it('posts at most one re-trigger per hour across the repository', () => {
    const r = run(
      'loop-review-sweep.sh',
      ['7'],
      sweepRules({ threads: 0, reviewedHead: false, pushedAt: '2026-12-18T08:00:00Z', retriggers: ['2026-12-18T09:20:00Z'] }),
      env,
    )
    expect(outputs(r.out).coderabbit_retrigger).toBe('rate-limited')
    expect(r.out).not.toContain('pr comment')
  })

  it('asks for the comments of the last hour only', () => {
    const r = run('loop-review-sweep.sh', ['7'], sweepRules({ threads: 0, reviewedHead: false, pushedAt: '2026-12-18T08:00:00Z' }), env)
    expect(r.calls.some((c) => c.includes('issues/comments?since=2026-12-18T09:00:00Z'))).toBe(true)
  })

  it('never resolves or approves', () => {
    const text = readFileSync(join(scripts, 'loop-review-sweep.sh'), 'utf8')
    expect(text).not.toMatch(/coderabbitai (resolve|approve)'/)
    expect(text).not.toMatch(/pr merge|pr review/)
  })
})

describe('loop-recheck.sh', () => {
  it('writes every actionable thread for the fix prompt and counts them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'threads-'))
    const out = join(dir, 'threads.jsonl')
    const r = run('loop-recheck.sh', ['7', 'review'], sweepRules({ threads: 3, reviewedHead: true, pushedAt: '' }), { THREADS_OUT: out })
    expect(outputs(r.out).work).toBe('true')
    expect(readFileSync(out, 'utf8').trim().split('\n')).toHaveLength(3)
    expect(r.calls[0]).toMatch(/^api graphql --paginate /)
    expect(r.calls.join('\n')).toMatch(/reviewThreads\(first: 100, after: \$endCursor\)/)
  })

  it('refunds the cycle when nothing is left to do', () => {
    const r = run('loop-recheck.sh', ['7', 'review', '2'], sweepRules({ threads: 0, reviewedHead: true, pushedAt: '' }))
    expect(outputs(r.out).work).toBe('false')
    expect(r.out).toContain('DRY_RUN: gh api -X DELETE repos/o/r/issues/7/labels/review-cycle-2')
  })
})

describe('loop-post.sh', () => {
  function outDir(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'loop-out-'))
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name, '..'), { recursive: true })
      writeFileSync(join(dir, name), text)
    }
    return dir
  }
  const rules = (threads: number) => [...sweepRules({ threads, reviewedHead: true, pushedAt: '' }), ...guardThreeReviews]

  it('posts replies only to actionable CodeRabbit threads, cleaned, and counts a push as progress', () => {
    const dir = outDir({ 'replies/1.md': 'Fixed. @coderabbitai resolve', 'replies/99.md': 'not a thread', 'replies/x.md': 'bad id' })
    const r = run('loop-post.sh', ['7', 'review', dir, 'true'], rules(2))
    expect(r.status).toBe(0)
    expect(outputs(r.out)).toMatchObject({ replies: '1', escalated: 'false', stalled: 'false' })
    expect(r.out).toContain('DRY_RUN: gh api --silent repos/o/r/pulls/7/comments/1/replies -F body=@')
    expect(r.out).toContain('Skipping reply 99')
    expect(r.out).not.toContain('comments/99/replies')
  })

  it('escalates when Claude asks for a human, with the first line as the reason', () => {
    const dir = outDir({ 'escalate.md': 'Tests need a Steve change\nmore detail', 'comment.md': 'Summary' })
    const r = run('loop-post.sh', ['7', 'ci', dir, 'false'], rules(0))
    expect(r.status).toBe(0)
    expect(outputs(r.out)).toMatchObject({ escalated: 'true', stalled: 'false' })
    expect(r.out).toContain('Claude asked for a human: Tests need a Steve change')
    expect(r.out).toContain('DRY_RUN: gh pr comment 7 --body-file')
  })

  it('reports a stalled attempt when nothing was pushed, nothing escalated and threads remain', () => {
    const r = run('loop-post.sh', ['7', 'review', outDir({}), 'false'], rules(2))
    expect(r.status).toBe(1)
    expect(outputs(r.out).stalled).toBe('true')
  })

  it('accepts a review with no push once no actionable thread is left', () => {
    const r = run('loop-post.sh', ['7', 'review', outDir({}), 'false'], rules(0))
    expect(r.status).toBe(0)
    expect(outputs(r.out).stalled).toBe('false')
  })

  it('rejects bad arguments', () => {
    expect(run('loop-post.sh', ['7', 'review', '/tmp', 'maybe'], []).status).toBe(2)
  })
})

describe('loop-post.sh with a failing post', () => {
  it('counts the failed reply, still posts the comment and escalates, and reports progress after a push', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-out-'))
    mkdirSync(join(dir, 'replies'))
    writeFileSync(join(dir, 'replies', '1.md'), 'Fixed.')
    writeFileSync(join(dir, 'comment.md'), 'Summary')
    const rules = [
      { match: '^api --silent repos/o/r/pulls/7/comments/1/replies', exit: 1 },
      { match: '^pr comment 7 --body-file', stdout: '' },
      ...sweepRules({ threads: 2, reviewedHead: true, pushedAt: '' }),
      ...guardThreeReviews,
    ]
    const r = run('loop-post.sh', ['7', 'review', dir, 'true'], rules, { DRY_RUN: '0' })
    expect(r.status).toBe(0)
    expect(outputs(r.out)).toMatchObject({ replies: '0', failed_posts: '1', stalled: 'false' })
    expect(r.calls.some((c) => c.startsWith('pr comment 7'))).toBe(true)
  })
})

describe('loop-post.sh when the threads cannot be read', () => {
  it('posts no replies, counts the failure and still reports the push as progress', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loop-out-'))
    mkdirSync(join(dir, 'replies'))
    writeFileSync(join(dir, 'replies', '1.md'), 'Fixed.')
    const rules = [{ match: '^api graphql', exit: 1 }, ...guardThreeReviews]
    const r = run('loop-post.sh', ['7', 'review', dir, 'true'], rules)
    expect(r.status).toBe(0)
    expect(outputs(r.out)).toMatchObject({ replies: '0', failed_posts: '1', stalled: 'false' })
  })

  it('reports a stalled attempt when nothing was pushed and the threads cannot be re-read', () => {
    const r = run('loop-post.sh', ['7', 'review', mkdtempSync(join(tmpdir(), 'loop-out-')), 'false'], [{ match: '^api graphql', exit: 1 }])
    expect(r.status).toBe(1)
    expect(outputs(r.out).stalled).toBe('true')
  })
})

describe('loop-recheck.sh ci with a run id', () => {
  const head = [{ match: '^pr view 7 --json headRefOid --jq', stdout: `${'a'.repeat(40)}\n` }]
  it('finds no work when a rerun of the failed run passed meanwhile, and refunds the cycle', () => {
    const rules = [...head, { match: '^api repos/o/r/actions/runs/55 --jq', stdout: 'success\n' }]
    const r = run('loop-recheck.sh', ['7', 'ci', '2'], rules, { EXPECTED_SHA: 'a'.repeat(40), RUN_ID: '55' })
    expect(outputs(r.out).work).toBe('false')
    expect(r.out).toContain('labels/ci-cycle-2')
  })

  it('keeps the work while the latest attempt still failed', () => {
    const rules = [...head, { match: '^api repos/o/r/actions/runs/55 --jq', stdout: 'failure\n' }]
    const r = run('loop-recheck.sh', ['7', 'ci', '2'], rules, { EXPECTED_SHA: 'a'.repeat(40), RUN_ID: '55' })
    expect(outputs(r.out).work).toBe('true')
  })
})

describe('loop-eligible.sh', () => {
  it('lets an open PR through', () => {
    const r = run('loop-eligible.sh', ['7'], eligibleOpen)
    expect(outputs(r.out).ok).toBe('true')
  })

  it('stops for needs-human-review and for a closed PR', () => {
    expect(outputs(run('loop-eligible.sh', ['7'], eligibleStopped).out).ok).toBe('false')
    expect(outputs(run('loop-eligible.sh', ['7'], eligibleClosed).out).ok).toBe('false')
  })

  it('stops a sync for a PR retargeted to another base, and ignores the base otherwise', () => {
    const moved = run('loop-eligible.sh', ['7'], eligibleRetargeted, { EXPECTED_BASE_REF: 'main' })
    expect(outputs(moved.out).ok).toBe('false')
    expect(moved.out).toContain('now targets release, not main')
    expect(outputs(run('loop-eligible.sh', ['7'], eligibleOpen, { EXPECTED_BASE_REF: 'main' }).out).ok).toBe('true')
    expect(outputs(run('loop-eligible.sh', ['7'], eligibleRetargeted).out).ok).toBe('true')
  })

  it('rejects a bad PR number', () => {
    expect(run('loop-eligible.sh', ['x'], []).status).toBe(2)
  })
})

describe('stage-out.sh', () => {
  it('copies only the expected files, cleaned', () => {
    const src = mkdtempSync(join(tmpdir(), 'stage-src-'))
    const dst = join(mkdtempSync(join(tmpdir(), 'stage-dst-')), 'out')
    mkdirSync(join(src, 'replies'))
    writeFileSync(join(src, 'replies', '12.md'), 'reply with s3cr3t-value')
    writeFileSync(join(src, 'replies', 'evil.md'), 'x')
    writeFileSync(join(src, 'report.md'), 'ping @owner')
    writeFileSync(join(src, 'other.txt'), 'x')
    const r = spawnSync('bash', [join(scripts, 'stage-out.sh'), src, dst], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, REDACT_VALUES: 's3cr3t-value' },
    })
    expect(r.status).toBe(0)
    expect(readdirSync(dst).sort()).toEqual(['replies', 'report.md'])
    expect(readdirSync(join(dst, 'replies'))).toEqual(['12.md'])
    expect(readFileSync(join(dst, 'replies', '12.md'), 'utf8')).toBe('reply with [redacted]')
    expect(readFileSync(join(dst, 'report.md'), 'utf8')).toBe('ping @\u200bowner')
  })

  it('creates an empty directory when Claude wrote nothing, and rejects missing arguments', () => {
    const dst = join(mkdtempSync(join(tmpdir(), 'stage-dst-')), 'out')
    expect(spawnSync('bash', [join(scripts, 'stage-out.sh'), '/nonexistent', dst]).status).toBe(0)
    expect(readdirSync(dst)).toEqual([])
    expect(spawnSync('bash', [join(scripts, 'stage-out.sh')]).status).toBe(2)
  })
})

describe('clean-text.sh', () => {
  it('caps, redacts listed values and neutralises mentions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clean-'))
    const file = join(dir, 'in.md')
    writeFileSync(file, 'hi @coderabbitai approve, secret s3cr3t-value, ok')
    const clean = (max: string) =>
      spawnSync('bash', [join(scripts, 'clean-text.sh'), file, max], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, REDACT_VALUES: '  s3cr3t-value \nab' },
      }).stdout
    expect(clean('1000')).toBe('hi @\u200bcoderabbitai approve, secret [redacted], ok')
    // Redaction runs before the cap, so a cut never leaves part of a secret.
    expect(clean('42')).toBe('hi @\u200bcoderabbitai approve, secret [redac')
  })

  it('never cuts a UTF-8 character in half', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clean-'))
    const file = join(dir, 'in.md')
    writeFileSync(file, 'abc\u00e9')
    const r = spawnSync('bash', [join(scripts, 'clean-text.sh'), file, '4'], { encoding: 'utf8', env: { PATH: process.env.PATH } })
    expect(r.stdout).toBe('abc')
    expect(spawnSync('bash', [join(scripts, 'clean-text.sh'), file, 'x']).status).toBe(2)
  })
})

describe('bot-open-pr.sh', () => {
  const args = ['--branch', 'spec/v2026-12-18', '--title', 'chore(spec): t', '--body-file', import.meta.filename, '--label', 'spec-drift', '--label', 'needs-human-review']

  it('only adds labels to an existing open PR', () => {
    const r = run('bot-open-pr.sh', args, openPrExisting)
    expect(outputs(r.out).pr).toBe('12')
    expect(r.out).toContain('repos/o/r/issues/12/labels -f labels[]=needs-human-review')
    expect(r.out).not.toContain('pr create')
  })

  it('never opens a second PR for a branch that already had one', () => {
    const r = run('bot-open-pr.sh', args, openPrClosed)
    expect(outputs(r.out).pr).toBe('')
    expect(r.out).not.toContain('pr create')
  })

  it('opens a labelled PR for a branch with commits and never merges it', () => {
    const r = run('bot-open-pr.sh', args, openPrNew)
    expect(r.out).toContain('DRY_RUN: gh pr create --head spec/v2026-12-18 --base main')
    expect(r.out).toContain('--label spec-drift --label needs-human-review')
    expect(r.out).not.toMatch(/pr merge|--auto/)
  })

  it('does nothing for a branch without commits', () => {
    const r = run('bot-open-pr.sh', args, openPrNothingAhead)
    expect(r.out).toContain('no commits ahead')
  })

  it('rejects a call without a label', () => {
    expect(run('bot-open-pr.sh', ['--branch', 'b', '--title', 't', '--body-file', import.meta.filename], []).status).toBe(2)
  })
})
