/** fake-gh rule sets for the review-loop and PR-opening shell scripts. */

export interface GhRule {
  match: string
  stdout?: string
  exit?: number
}

export const HEAD = 'a'.repeat(40)

function prView(branch: string, labels: string[]): GhRule {
  return {
    match: '^pr view 7 --json state,headRefName,headRefOid,baseRefName,isCrossRepository,labels$',
    stdout: JSON.stringify({
      state: 'OPEN',
      headRefName: branch,
      headRefOid: HEAD,
      baseRefName: 'main',
      isCrossRepository: false,
      labels: labels.map((name) => ({ name })),
    }),
  }
}

export const guardNotLoop: GhRule[] = [prView('feature/other', [])]
export const guardEscalated: GhRule[] = [prView('spec/v2026-12-18', ['spec-drift', 'needs-human-review'])]
export const guardThreeReviews: GhRule[] = [
  prView('spec/v2026-12-18', ['review-cycle-1', 'review-cycle-3', 'review-cycle-2']),
]
export const guardBudgetUsed: GhRule[] = [
  prView('spec/v2026-12-18', ['spec-drift', 'review-cycle-1', 'review-cycle-2', 'review-cycle-3', 'review-cycle-4']),
]
export const guardCombinedCap: GhRule[] = [
  prView('spec/v2026-12-18', [
    'spec-drift',
    'review-cycle-1',
    'review-cycle-2',
    'review-cycle-3',
    'ci-cycle-1',
    'ci-cycle-2',
    'ci-cycle-3',
    'sync-cycle-1',
    'sync-cycle-2',
    'review-cycle-9',
  ]),
]

/** 2026-12-18T10:00:00Z */
export const NOW_EPOCH = '1797588000'

interface SweepOptions {
  threads: number
  runsInFlight?: number
  reviewedHead: boolean
  pushedAt: string
  retriggers?: string[]
}

export function sweepRules(o: SweepOptions): GhRule[] {
  const run = { event: 'workflow_dispatch', display_title: 'Review loop review PR #7', pull_requests: [] }
  return [
    { match: '^api graphql --paginate ', stdout: Array.from({ length: o.threads }, (_, i) => `{"comment_id":${i + 1}}\n`).join('') },
    { match: '^pr view 7 --json headRefName ', stdout: 'spec/v2026-12-18' },
    {
      match: '^api --paginate repos/o/r/actions/workflows/review-loop.yml/runs\\?status=queued',
      stdout: JSON.stringify({ workflow_runs: Array.from({ length: o.runsInFlight ?? 0 }, () => run) }),
    },
    { match: '^api --paginate repos/o/r/actions/workflows/review-loop.yml/runs', stdout: '{"workflow_runs":[]}' },
    { match: '^pr view 7 --json headRefOid ', stdout: HEAD },
    {
      match: '^api --paginate repos/o/r/pulls/7/reviews',
      stdout: JSON.stringify([
        { user: { login: 'coderabbitai[bot]' }, commit_id: o.reviewedHead ? HEAD : 'b'.repeat(40) },
      ]),
    },
    { match: `^api repos/o/r/actions/runs\\?head_sha=${HEAD}&per_page=100 `, stdout: o.pushedAt },
    {
      match: '^api --paginate repos/o/r/issues/comments\\?since=',
      stdout: JSON.stringify((o.retriggers ?? []).map((created_at) => ({ body: '@coderabbitai review', created_at }))),
    },
  ]
}

export const openPrExisting: GhRule[] = [
  { match: '^pr list --head spec/v2026-12-18 ', stdout: JSON.stringify([{ number: 12, state: 'OPEN', isCrossRepository: false }]) },
]
export const openPrClosed: GhRule[] = [
  { match: '^pr list --head spec/v2026-12-18 ', stdout: JSON.stringify([{ number: 11, state: 'MERGED', isCrossRepository: false }]) },
]
export const openPrNew: GhRule[] = [
  { match: '^pr list --head spec/v2026-12-18 ', stdout: '[]' },
  { match: '^api repos/o/r/compare/main\\.\\.\\.spec/v2026-12-18 ', stdout: '3' },
]
export const openPrNothingAhead: GhRule[] = [
  { match: '^pr list --head spec/v2026-12-18 ', stdout: '[]' },
  { match: '^api repos/o/r/compare/main\\.\\.\\.spec/v2026-12-18 ', stdout: '0' },
]

function eligibility(state: string, labels: string[], baseRefName = 'main'): GhRule[] {
  return [
    {
      match: '^pr view 7 --json state,labels,baseRefName$',
      stdout: JSON.stringify({ state, labels: labels.map((name) => ({ name })), baseRefName }),
    },
  ]
}
export const eligibleOpen = eligibility('OPEN', ['spec-drift'])
export const eligibleStopped = eligibility('OPEN', ['spec-drift', 'needs-human-review'])
export const eligibleClosed = eligibility('CLOSED', ['spec-drift'])
export const eligibleRetargeted = eligibility('OPEN', ['spec-drift'], 'release')
