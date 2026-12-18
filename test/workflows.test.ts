/** Every workflow parses, and the release workflow publishes through npm trusted publishing (OIDC) only. */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

interface Step {
  name?: string
  uses?: string
  run?: string
  with?: Record<string, unknown>
  env?: Record<string, unknown>
}

const dir = fileURLToPath(new URL('../.github/workflows/', import.meta.url))
const text = (file: string) => readFileSync(`${dir}${file}`, 'utf8')

describe('.github/workflows', () => {
  it.each(readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)))('%s parses as YAML with jobs', (file) => {
    const workflow = parse(text(file))
    expect(workflow.jobs, file).toBeTypeOf('object')
  })
})

describe('dependencies come from the public npm registry only', () => {
  const root = fileURLToPath(new URL('../', import.meta.url))

  it.each(readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)))('%s neither reads GitHub Packages nor passes a registry token', (file) => {
    const raw = text(file)
    expect(raw).not.toMatch(/npm\.pkg\.github\.com/)
    expect(raw).not.toMatch(/packages:\s*read/)
    expect(raw).not.toMatch(/NODE_AUTH_TOKEN:/)
  })

  it('has no repository .npmrc and a lockfile without GitHub Packages tarballs', () => {
    expect(existsSync(`${root}.npmrc`)).toBe(false)
    expect(readFileSync(`${root}pnpm-lock.yaml`, 'utf8')).not.toMatch(/npm\.pkg\.github\.com/)
  })
})

describe('.github/workflows/release.yml', () => {
  const raw = text('release.yml')
  const workflow = parse(raw)
  const jobs = Object.values(workflow.jobs) as { steps: Step[]; permissions?: unknown }[]
  const steps = jobs.flatMap((job) => job.steps)
  const runs = (pattern: RegExp) => steps.filter((s) => s.run !== undefined && pattern.test(s.run))

  it('runs only on a pushed vX.Y.Z tag', () => {
    expect(workflow.on).toEqual({ push: { tags: ['v*.*.*'] } })
  })

  it('grants each job only what it uses: OIDC to publish, repository writes to the release', () => {
    expect(workflow.permissions).toEqual({})
    expect(workflow.jobs.publish.permissions).toEqual({ contents: 'read', 'id-token': 'write' })
    expect(workflow.jobs['github-release'].permissions).toEqual({ contents: 'write' })
    expect(Object.keys(workflow.jobs)).toEqual(['publish', 'github-release'])
  })

  it('pins every action to a full commit SHA', () => {
    const uses = steps.flatMap((s) => (s.uses ? [s.uses] : []))
    expect(uses.length).toBeGreaterThan(0)
    for (const ref of uses) expect(ref, ref).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/)
  })

  it('never uses an npm token or a registry-url .npmrc for publishing', () => {
    expect(raw).not.toMatch(/NPM_TOKEN/)
    for (const step of steps) expect(step.with?.['registry-url'], step.name).toBeUndefined()
    const publish = runs(/\bnpm publish\b/)
    expect(publish).toHaveLength(1)
    expect(publish[0].run).toMatch(/npm publish --access public/)
    expect(publish[0].env ?? {}).not.toHaveProperty('NODE_AUTH_TOKEN')
  })

  it('installs Node 22.14+ and an npm that supports trusted publishing', () => {
    const node = steps.find((s) => s.uses?.startsWith('actions/setup-node@'))
    expect(Number(String(node?.with?.['node-version']).split('.')[0])).toBeGreaterThanOrEqual(24)
    expect(runs(/npm install -g npm@\^11\.5\.1/)).toHaveLength(1)
    expect(runs(/corepack enable/)).toHaveLength(1)
  })

  it('installs dependencies without any registry token', () => {
    expect(steps.filter((s) => s.env && 'NODE_AUTH_TOKEN' in s.env)).toEqual([])
    expect(runs(/pnpm install --frozen-lockfile/)).toHaveLength(1)
  })

  it('checks, tests and builds, then guards the version before publishing, each command in its own step', () => {
    const order = [
      /pnpm typecheck/,
      /pnpm test:coverage/,
      /pnpm build/,
      /check-release-version\.mjs "\$TAG"$/m,
      /check-release-version\.mjs "\$TAG" --npm-versions/,
      /pnpm bundle/,
      /npm publish/,
      /gh release upload/,
    ].map((pattern) => {
      const matching = steps.flatMap((s, i) => (s.run !== undefined && pattern.test(s.run) ? [i] : []))
      expect(matching, String(pattern)).toHaveLength(1)
      return matching[0]
    })
    expect(new Set(order).size, String(order)).toBe(order.length)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('attaches steve-mcp.mcpb in a separate job, so a failed upload re-runs without publishing again', () => {
    const [publishName, releaseName] = Object.keys(workflow.jobs)
    const publishJob = workflow.jobs[publishName] as { steps: Step[] }
    const releaseJob = workflow.jobs[releaseName] as { needs?: unknown; steps: Step[] }
    expect(Object.keys(workflow.jobs)).toHaveLength(2)
    expect(releaseJob.needs).toBe(publishName)

    const upload = publishJob.steps.find((s) => s.uses?.startsWith('actions/upload-artifact@'))
    const download = releaseJob.steps.find((s) => s.uses?.startsWith('actions/download-artifact@'))
    expect(upload?.with).toMatchObject({ name: 'steve-mcp-mcpb', path: 'steve-mcp.mcpb', 'if-no-files-found': 'error' })
    expect(download?.with).toMatchObject({ name: 'steve-mcp-mcpb' })
    // Uploaded before npm publish: a failed upload then stops the job before npm has the version.
    const publishIndex = publishJob.steps.findIndex((s) => s.run !== undefined && /\bnpm publish\b/.test(s.run))
    expect(publishJob.steps.indexOf(upload as Step)).toBeLessThan(publishIndex)

    expect(publishJob.steps.some((s) => s.run?.includes('gh release'))).toBe(false)
    expect(releaseJob.steps.some((s) => s.run !== undefined && /\bnpm\b|pnpm/.test(s.run))).toBe(false)
    const release = releaseJob.steps.map((s) => s.run ?? '').join('\n')
    expect(release).toMatch(/gh release create "\$TAG" --verify-tag --generate-notes/)
    expect(release).toMatch(/gh release upload "\$TAG" steve-mcp\.mcpb --clobber/)
  })
})
