/** Every workflow parses, and the release workflow publishes through npm trusted publishing (OIDC) only. */

import { readdirSync, readFileSync } from 'node:fs'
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

describe('.github/workflows/release.yml', () => {
  const raw = text('release.yml')
  const workflow = parse(raw)
  const jobs = Object.values(workflow.jobs) as { steps: Step[]; permissions?: unknown }[]
  const steps = jobs.flatMap((job) => job.steps)
  const runs = (pattern: RegExp) => steps.filter((s) => s.run !== undefined && pattern.test(s.run))

  it('runs only on a pushed vX.Y.Z tag', () => {
    expect(workflow.on).toEqual({ push: { tags: ['v*.*.*'] } })
  })

  it('asks for exactly the OIDC, release-asset and GitHub Packages read permissions', () => {
    expect(workflow.permissions).toEqual({ contents: 'write', 'id-token': 'write', packages: 'read' })
    for (const job of jobs) expect(job.permissions).toBeUndefined()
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

  it('gives the GitHub Packages token to the install step only', () => {
    const withToken = steps.filter((s) => s.env && 'NODE_AUTH_TOKEN' in s.env)
    expect(withToken).toHaveLength(1)
    expect(withToken[0].run).toMatch(/pnpm install --frozen-lockfile/)
  })

  it('checks, tests and builds, then guards the version before publishing', () => {
    const order = [
      /pnpm typecheck/,
      /pnpm test:coverage/,
      /pnpm build/,
      /check-release-version\.mjs "\$TAG"$/m,
      /check-release-version\.mjs "\$TAG" --npm-versions/,
      /npm publish/,
      /gh release upload/,
    ].map((pattern) => steps.findIndex((s) => s.run !== undefined && pattern.test(s.run)))
    expect(order.every((i) => i >= 0), String(order)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('attaches steve-mcp.mcpb to the release, creating it with generated notes when missing', () => {
    expect(runs(/pnpm bundle/)).toHaveLength(1)
    const release = runs(/gh release/)
    expect(release.map((s) => s.run).join('\n')).toMatch(/gh release create "\$TAG" --verify-tag --generate-notes/)
    expect(release.map((s) => s.run).join('\n')).toMatch(/gh release upload "\$TAG" steve-mcp\.mcpb --clobber/)
  })
})
