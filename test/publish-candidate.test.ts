/**
 * The trusted publisher (.github/actions/publish-candidate) run for real against throwaway git
 * repositories: it pushes a bundle that extends the expected base, and refuses a wrong base, a
 * non-descendant, a .github change and a failing scan. Hooks never run.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const root = join(import.meta.dirname, '..')
const action = parse(readFileSync(join(root, '.github', 'actions', 'publish-candidate', 'action.yml'), 'utf8')) as {
  runs: { steps: { name?: string; run: string }[] }
}
const script = action.runs.steps.find((s) => s.name === 'Validate and push the candidate')?.run ?? ''

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim()

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'publish-'))
  const remote = join(dir, 'remote.git')
  git(dir, 'init', '--bare', remote)
  const author = join(dir, 'author')
  git(dir, 'clone', '--quiet', remote, author)
  writeFileSync(join(author, 'a.txt'), 'a\n')
  git(author, 'add', '.')
  git(author, 'commit', '--quiet', '-m', 'base')
  git(author, 'push', '--quiet', 'origin', 'HEAD:main')
  const base = git(author, 'rev-parse', 'HEAD')
  const publisher = join(dir, 'publisher')
  git(dir, 'clone', '--quiet', remote, publisher)
  // The action pushes to https://.../${GITHUB_REPOSITORY}.git; rewrite that URL to the bare repo.
  git(publisher, 'config', `url.${remote}.insteadOf`, 'https://x-access-token:T@github.com/o/r.git')
  // A hook that would leak: it must never run.
  mkdirSync(join(publisher, '.git', 'hooks'), { recursive: true })
  writeFileSync(join(publisher, '.git', 'hooks', 'pre-push'), `#!/bin/sh\ntouch '${join(dir, 'hook-ran')}'\n`)
  chmodSync(join(publisher, '.git', 'hooks', 'pre-push'), 0o755)
  return { dir, remote, author, publisher, base }
}

function bundle(t: ReturnType<typeof setup>, from: string) {
  const out = join(t.dir, `bundle-${Math.random().toString(36).slice(2)}`)
  mkdirSync(out)
  writeFileSync(join(out, 'base.sha'), `${from}\n`)
  if (git(t.author, 'rev-parse', 'HEAD') !== from) git(t.author, 'bundle', 'create', '--quiet', join(out, 'candidate.bundle'), `${from}..HEAD`)
  writeFileSync(join(out, 'complete'), 'bundle\n')
  return out
}

function publish(t: ReturnType<typeof setup>, out: string, expected: string, extra: Record<string, string> = {}) {
  const output = join(t.dir, `out-${Math.random().toString(36).slice(2)}`)
  writeFileSync(output, '')
  const r = spawnSync('bash', ['-c', script], {
    cwd: t.publisher,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: t.dir,
      GITHUB_OUTPUT: output,
      GITHUB_REPOSITORY: 'o/r',
      RUNNER_TEMP: t.dir,
      BUNDLE_DIR: out,
      EXPECTED_BASE: expected,
      BRANCH: 'spec/v1',
      COMPARE_REF: 'main',
      SCAN: '',
      SCAN_SUBDIR: '',
      TOKEN: 'T',
      ...extra,
    },
  })
  return { status: r.status, out: r.stdout + r.stderr, outputs: readFileSync(output, 'utf8') }
}

function commit(t: ReturnType<typeof setup>, path: string, text: string) {
  mkdirSync(join(t.author, path, '..'), { recursive: true })
  writeFileSync(join(t.author, path), text)
  git(t.author, 'add', '.')
  git(t.author, 'commit', '--quiet', '-m', `change ${path}`)
}

describe('publish-candidate', () => {
  it('pushes a bundle that extends the expected base, without running hooks', () => {
    const t = setup()
    commit(t, 'b.txt', 'b\n')
    const r = publish(t, bundle(t, t.base), t.base)
    expect(r.status, r.out).toBe(0)
    expect(r.outputs).toContain('pushed=true')
    expect(git(t.remote, 'rev-parse', 'spec/v1')).toBe(git(t.author, 'rev-parse', 'HEAD'))
    expect(spawnSync('test', ['-e', join(t.dir, 'hook-ran')]).status).toBe(1)
  })

  it('reports nothing to push when there are no new commits', () => {
    const t = setup()
    const r = publish(t, bundle(t, t.base), t.base)
    expect(r.status).toBe(0)
    expect(r.outputs).toContain('pushed=false')
  })

  it('refuses a handoff whose bundling did not complete (refused or failed), even without a bundle', () => {
    const t = setup()
    commit(t, 'b.txt', 'b\n')
    const out = bundle(t, t.base)
    rmSync(join(out, 'complete'))
    rmSync(join(out, 'candidate.bundle'))
    const r = publish(t, out, t.base)
    expect(r.status).toBe(1)
    expect(r.out).toMatch(/did not finish bundling/)
  })

  it("installs the trusted commit's dependencies, without lifecycle scripts, only when a scan is set", () => {
    const install = action.runs.steps.find((s) => s.name === "Install the scan's dependencies (trusted commit)")
    expect(install?.run).toBe('pnpm install --frozen-lockfile --ignore-scripts')
    expect((install as { if?: string } | undefined)?.if).toBe("inputs.scan != ''")
  })

  it('re-reads the PR base right before pushing and pushes nothing after a retarget', () => {
    const t = setup()
    commit(t, 'b.txt', 'b\n')
    const out = bundle(t, t.base)
    const bin = join(t.dir, 'bin')
    mkdirSync(bin)
    const gh = (base: string) => {
      writeFileSync(join(bin, 'gh'), `#!/usr/bin/env bash\necho "$*" >> "${join(t.dir, 'gh.log')}"\necho ${base}\n`)
      chmodSync(join(bin, 'gh'), 0o755)
    }
    const env = { PATH: `${bin}:${process.env.PATH}`, PR: '7', PR_BASE: 'main' }
    gh('release')
    const moved = publish(t, out, t.base, env)
    expect(moved.status, moved.out).toBe(0)
    expect(moved.outputs).toContain('stale=true')
    expect(moved.outputs).toContain('pushed=false')
    expect(moved.out).toContain('now targets release, not main')
    expect(readFileSync(join(t.dir, 'gh.log'), 'utf8')).toContain('pr view 7 --repo o/r --json baseRefName')
    gh('main')
    const same = publish(t, out, t.base, env)
    expect(same.status, same.out).toBe(0)
    expect(same.outputs).toContain('pushed=true')
  })

  it('retries a failed base read and, when it keeps failing, pushes nothing and reports a race', () => {
    const t = setup()
    commit(t, 'b.txt', 'b\n')
    const out = bundle(t, t.base)
    const bin = join(t.dir, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'gh'), `#!/usr/bin/env bash\necho x >> "${join(t.dir, 'gh.log')}"\nexit 1\n`)
    writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n')
    chmodSync(join(bin, 'gh'), 0o755)
    chmodSync(join(bin, 'sleep'), 0o755)
    const r = publish(t, out, t.base, { PATH: `${bin}:${process.env.PATH}`, PR: '7', PR_BASE: 'main' })
    expect(r.status, r.out).toBe(0)
    expect(r.outputs).toContain('stale=true')
    expect(r.outputs).toContain('pushed=false')
    expect(r.out).toContain('Could not read the base of PR #7')
    expect(readFileSync(join(t.dir, 'gh.log'), 'utf8').trim().split('\n')).toHaveLength(3)
  })

  it('refuses a base.sha that differs from the authoring job output', () => {
    const t = setup()
    commit(t, 'b.txt', 'b\n')
    const r = publish(t, bundle(t, t.base), 'f'.repeat(40))
    expect(r.status).toBe(1)
    expect(r.out).toMatch(/does not match the commit the authoring job started from/)
  })

  it('refuses a change under .github', () => {
    const t = setup()
    commit(t, '.github/workflows/x.yml', 'on: push\n')
    const r = publish(t, bundle(t, t.base), t.base)
    expect(r.status).toBe(1)
    expect(r.out).toMatch(/changes \.github\//)
    expect(() => git(t.remote, 'rev-parse', '--verify', '--quiet', 'spec/v1')).toThrow()
  })

  it('refuses a .github change that a later commit reverts', () => {
    const t = setup()
    commit(t, '.github/workflows/x.yml', 'on: push\n')
    git(t.author, 'rm', '--quiet', '.github/workflows/x.yml')
    git(t.author, 'commit', '--quiet', '-m', 'revert')
    const r = publish(t, bundle(t, t.base), t.base)
    expect(r.status).toBe(1)
    expect(r.out).toMatch(/changes \.github\//)
  })

  it('accepts a plain merge of the base branch even when the base changed .github', () => {
    const t = setup()
    commit(t, 'b.txt', 'b\n')
    const head = git(t.author, 'rev-parse', 'HEAD')
    git(t.author, 'push', '--quiet', 'origin', `${head}:refs/heads/spec/v1`)
    // main moves on with a workflow change, then the PR branch merges it
    git(t.author, 'switch', '--quiet', '-c', 'side', t.base)
    commit(t, '.github/workflows/ci.yml', 'on: push\n')
    git(t.author, 'push', '--quiet', 'origin', 'HEAD:main')
    git(t.author, 'switch', '--quiet', '--detach', head)
    git(t.author, 'merge', '--quiet', '--no-edit', 'side')
    const r = publish(t, bundle(t, head), head)
    expect(r.status, r.out).toBe(0)
    expect(r.outputs).toContain('pushed=true')
  })

  it('reports a branch that moved on as stale instead of failing', () => {
    const t = setup()
    git(t.author, 'push', '--quiet', 'origin', `${t.base}:refs/heads/spec/v1`)
    const other = join(t.dir, 'other')
    git(t.dir, 'clone', '--quiet', '--branch', 'spec/v1', t.remote, other)
    writeFileSync(join(other, 'c.txt'), 'c\n')
    git(other, 'add', '.')
    git(other, 'commit', '--quiet', '-m', 'sync')
    git(other, 'push', '--quiet', 'origin', 'HEAD:spec/v1')
    commit(t, 'b.txt', 'b\n')
    const r = publish(t, bundle(t, t.base), t.base)
    expect(r.status, r.out).toBe(0)
    expect(r.outputs).toContain('stale=true')
    expect(r.outputs).toContain('pushed=false')
  })

  it('scans files the candidate marks export-ignore', () => {
    const t = setup()
    commit(t, '.gitattributes', 'src/hidden.ts export-ignore\n')
    commit(t, 'src/hidden.ts', 'x\n')
    const scan = join(t.dir, 'scan.sh')
    writeFileSync(scan, '#!/bin/sh\nif [ -f "$1/hidden.ts" ]; then echo "excluded endpoint"; exit 1; fi\n')
    chmodSync(scan, 0o755)
    const r = publish(t, bundle(t, t.base), t.base, { SCAN: scan, SCAN_SUBDIR: 'src' })
    expect(r.status).toBe(1)
    expect(r.out).toContain('excluded endpoint')
  })

  it('runs the trusted scan on the candidate tree and refuses when it fails', () => {
    const t = setup()
    commit(t, 'src/bad.ts', 'x\n')
    const scan = join(t.dir, 'scan.sh')
    writeFileSync(scan, '#!/bin/sh\nif [ -f "$1/bad.ts" ]; then echo "excluded endpoint"; exit 1; fi\n')
    chmodSync(scan, 0o755)
    const r = publish(t, bundle(t, t.base), t.base, { SCAN: scan, SCAN_SUBDIR: 'src' })
    expect(r.status).toBe(1)
    expect(r.out).toContain('excluded endpoint')
  })
})

describe('bundle-candidate.sh', () => {
  const script = join(root, '.github', 'scripts', 'bundle-candidate.sh')
  const bundleIt = (t: ReturnType<typeof setup>, redact: string) => {
    const out = join(t.dir, `b-${Math.random().toString(36).slice(2)}`)
    const r = spawnSync('bash', [script, t.base, out], { cwd: t.author, encoding: 'utf8', env: { PATH: process.env.PATH, REDACT_VALUES: redact } })
    return { status: r.status, out: r.stdout + r.stderr, dir: out }
  }

  it('bundles clean commits', () => {
    const t = setup()
    commit(t, 'b.txt', 'b\n')
    const r = bundleIt(t, '  s3cr3t-value  \nab')
    expect(r.status, r.out).toBe(0)
    expect(readFileSync(join(r.dir, 'base.sha'), 'utf8').trim()).toBe(t.base)
    expect(spawnSync('test', ['-s', join(r.dir, 'candidate.bundle')]).status).toBe(0)
    expect(readFileSync(join(r.dir, 'complete'), 'utf8').trim()).toBe('bundle')
  })

  it('refuses commits that carry a listed value, even when a later commit removes it', () => {
    const t = setup()
    commit(t, 'leak.txt', 'token s3cr3t-value\n')
    commit(t, 'leak.txt', 'gone\n')
    const r = bundleIt(t, 's3cr3t-value')
    expect(r.status).toBe(1)
    expect(r.out).toContain('contains a sandbox credential')
    expect(spawnSync('test', ['-e', join(r.dir, 'candidate.bundle')]).status).toBe(1)
    expect(spawnSync('test', ['-e', join(r.dir, 'complete')]).status).toBe(1)
  })

  it('refuses a value in a commit header (author name)', () => {
    const t = setup()
    writeFileSync(join(t.author, 'b.txt'), 'b\n')
    git(t.author, 'add', '.')
    git(t.author, 'commit', '--quiet', '-m', 'clean', '--author', 's3cr3t-value <x@example.com>')
    const r = bundleIt(t, 's3cr3t-value')
    expect(r.status, r.out).toBe(1)
    expect(r.out).toContain('contains a sandbox credential')
  })

  it('refuses a value that only a merge resolution adds', () => {
    const t = setup()
    git(t.author, 'switch', '--quiet', '-c', 'side')
    commit(t, 'b.txt', 'b\n')
    git(t.author, 'switch', '--quiet', '--detach', t.base)
    git(t.author, 'merge', '--quiet', '--no-ff', '--no-commit', 'side')
    writeFileSync(join(t.author, 'leak.txt'), 'token s3cr3t-value\n')
    git(t.author, 'add', 'leak.txt')
    git(t.author, 'commit', '--quiet', '--no-edit')
    const r = bundleIt(t, 's3cr3t-value')
    expect(r.status, r.out).toBe(1)
    expect(r.out).toContain('contains a sandbox credential')
  })

  it('writes only base.sha when there is nothing new, and rejects a bad base', () => {
    const t = setup()
    const r = bundleIt(t, '')
    expect(r.status).toBe(0)
    expect(r.out).toContain('No new commits')
    expect(readFileSync(join(r.dir, 'complete'), 'utf8').trim()).toBe('none')
    expect(spawnSync('bash', [script, 'nope', t.dir], { cwd: t.author }).status).toBe(2)
  })
})
