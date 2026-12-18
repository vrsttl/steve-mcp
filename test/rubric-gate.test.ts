/** The rubric gate: validates Claude's judgment, forces the hard exclusions to NO, renders the records. */
import { describe, expect, it } from 'vitest'

import { gate, main, renderBuildBody, renderDeclineIssue, slugFor } from '../scripts/ci/rubric-gate.mjs'
import { candidates, judgment } from './fixtures/tool-policy.fixture.js'

describe('gate', () => {
  const result = gate(candidates, judgment)

  it('builds a YES that passes the policy', () => {
    expect(result.errors).toEqual([])
    expect(result.build.map((e) => [e.operation, e.slug, e.answers?.tool])).toEqual([['GET /widget', 'get-widget-7015d0a5', 'widget_list']])
  })

  it('turns a YES on an excluded endpoint into a NO, and declines excluded endpoints nobody judged', () => {
    const declined = Object.fromEntries(result.decline.map((e) => [e.operation, e]))
    expect(Object.keys(declined).sort()).toEqual(['GET /delivery', 'POST /auth/role/{roleCode}', 'POST /order/{orderNumber}/reconsign'])
    expect(declined['POST /auth/role/{roleCode}']).toMatchObject({ decision: 'no', excluded: true })
    expect(declined['POST /auth/role/{roleCode}'].reasoning).toMatch(/^Hard exclusion: role and permission management/)
    expect(declined['POST /order/{orderNumber}/reconsign'].reasoning).toMatch(/^Hard exclusion: .*in place/)
    expect(declined['GET /delivery']).toMatchObject({ excluded: false, reasoning: 'delivery_list already returns the new field.' })
  })

  it('rejects a judgment for an endpoint that is not a candidate', () => {
    const r = gate(candidates, { endpoints: [...judgment.endpoints, { ...judgment.endpoints[0], operation: 'GET /invented' }] })
    expect(r.errors).toContain('GET /invented is not an added or changed endpoint of this release')
  })

  it('rejects a candidate without a judgment, unless it is excluded', () => {
    const r = gate(candidates, { endpoints: judgment.endpoints.filter((e) => e.operation !== 'GET /widget') })
    expect(r.errors).toEqual(['GET /widget has no judgment'])
  })

  it.each([
    [{ decision: 'maybe' }, /decision must be "yes" or "no"/],
    [{ answers: undefined }, /answers are missing/],
    [{ answers: 'yes' }, /answers are missing/],
    [{ answers: { ...judgment.endpoints[0].answers, operator_value: '' } }, /operator_value is missing/],
    [{ answers: { ...judgment.endpoints[0].answers, frequency: 'hourly' } }, /frequency must be one of daily, weekly, monthly, rare/],
    [{ answers: { ...judgment.endpoints[0].answers, capability: 'both' } }, /capability must be "new" or "extend"/],
    [{ answers: { ...judgment.endpoints[0].answers, risk: 'meh' } }, /risk must start with low, medium or high/],
    [{ answers: { ...judgment.endpoints[0].answers, tool: 'Widget List' } }, /tool must be a snake_case name/],
    [{ answers: { ...judgment.endpoints[0].answers, api_budget: '' } }, /api_budget is missing/],
    [{ reasoning: ' ' }, /reasoning is missing/],
  ])('rejects a malformed entry %#', (patch, message) => {
    const r = gate({ added: ['GET /widget'], changed: [] }, { endpoints: [{ ...judgment.endpoints[0], ...patch }] })
    expect(r.errors.join('\n')).toMatch(message)
    expect(r.build).toEqual([])
  })

  it('rejects a file that is not a judgment, and a duplicate', () => {
    expect(gate(candidates, null).errors).toEqual(['the judgment must be an object with an endpoints array'])
    expect(gate(candidates, { endpoints: 'x' }).errors).toEqual(['the judgment must be an object with an endpoints array'])
    const dup = gate({ added: ['GET /widget'], changed: [] }, { endpoints: [judgment.endpoints[0], judgment.endpoints[0]] })
    expect(dup.errors).toEqual(['GET /widget is judged twice'])
    expect(gate({ added: ['GET /widget'], changed: [] }, { endpoints: [42] }).errors).toEqual(['entry 1 is not an object'])
  })
})

describe('slugFor', () => {
  it('makes a branch-safe slug', () => {
    expect(slugFor('GET /delivery/{deliveryNumber}/shipment')).toBe('get-delivery-deliverynumber-shipment-0d21f23b')
  })

  it('keeps operations apart that read the same once punctuation is dropped', () => {
    expect(slugFor('GET /delivery/{x}')).not.toBe(slugFor('GET /delivery-x'))
    expect(slugFor('GET /delivery-x')).toBe(slugFor('GET /delivery-x'))
  })
})

describe('rendering', () => {
  const result = gate(candidates, judgment)

  it('lists every declined endpoint with its reasoning in one issue, mentions neutralised', () => {
    const md = renderDeclineIssue(result.decline, '0.3.0')
    expect(md).toContain('@vrsttl/steve-api-client 0.3.0')
    expect(md).toContain('### `GET /delivery`')
    expect(md).toContain('Hard exclusion')
    expect(md).not.toMatch(/(^|\s)@(?!vrsttl\/)\w/m)
  })

  it('puts the rubric answers in the build PR body', () => {
    const md = renderBuildBody(result.build[0], '0.3.0')
    expect(md).toContain('| Frequency | daily |')
    expect(md).toContain('| Tool | `widget_list` (new) |')
    expect(md).toContain('Daily @​someone question.')
    expect(md).toContain('docs/tool-rubric.md')
  })
})

describe('main', () => {
  function io(files: Record<string, string>) {
    const written: Record<string, string> = {}
    const out: string[] = []
    const err: string[] = []
    return {
      written,
      out,
      err,
      io: {
        readFile: (p: string) => {
          if (!(p in files)) throw new Error(`ENOENT ${p}`)
          return files[p]
        },
        writeFile: (p: string, t: string) => {
          written[p] = t
        },
        stdout: (l: string) => out.push(l),
        stderr: (l: string) => err.push(l),
      },
    }
  }
  const summary = JSON.stringify({ endpoints: candidates })

  it('writes the build list, the PR bodies and the decline issue', () => {
    const run = io({ 's.json': summary, 'j.json': JSON.stringify(judgment) })
    expect(main(['--summary', 's.json', '--judgment', 'j.json', '--version', '0.3.0', '--out', 'out'], run.io)).toBe(0)
    expect(JSON.parse(run.written['out/build.json'])).toEqual([
      { slug: 'get-widget-7015d0a5', branch: 'tool/0.3.0/get-widget-7015d0a5', operation: 'GET /widget', tool: 'widget_list' },
    ])
    expect(run.written['out/build-get-widget-7015d0a5.md']).toContain('widget_list')
    expect(run.written['out/decline.md']).toContain('POST /auth/role/{roleCode}')
    expect(run.out).toEqual(['build_count=1', 'decline_count=3'])
  })

  it('fails on an invalid judgment and writes nothing', () => {
    const run = io({ 's.json': summary, 'j.json': '{"endpoints":[]}' })
    expect(main(['--summary', 's.json', '--judgment', 'j.json', '--version', '0.3.0', '--out', 'out'], run.io)).toBe(1)
    expect(run.err).toEqual(['rubric-gate: GET /widget has no judgment', 'rubric-gate: GET /delivery has no judgment'])
    expect(run.written).toEqual({})
  })

  it('fails on unreadable JSON and on missing arguments', () => {
    const run = io({ 's.json': summary, 'j.json': 'not json' })
    expect(main(['--summary', 's.json', '--judgment', 'j.json', '--version', '0.3.0', '--out', 'out'], run.io)).toBe(1)
    expect(run.err[0]).toMatch(/^rubric-gate: cannot read j\.json:/)
    const noSummary = io({ 'j.json': '{}' })
    expect(main(['--summary', 's.json', '--judgment', 'j.json', '--version', '0.3.0', '--out', 'out'], noSummary.io)).toBe(1)
    expect(noSummary.err[0]).toMatch(/^rubric-gate: cannot read s\.json: Error: ENOENT/)
    const bare = io({})
    expect(main(['--summary', 's.json'], bare.io)).toBe(1)
    expect(bare.err).toEqual(['usage: rubric-gate.mjs --summary <f> --judgment <f> --version <v> --out <dir>'])
  })

  it('writes an empty decline issue body when nothing is declined', () => {
    const run = io({
      's.json': JSON.stringify({ endpoints: { added: ['GET /widget'], changed: [] } }),
      'j.json': JSON.stringify({ endpoints: [judgment.endpoints[0]] }),
    })
    expect(main(['--summary', 's.json', '--judgment', 'j.json', '--version', '0.3.0', '--out', 'out'], run.io)).toBe(0)
    expect(run.written['out/decline.md']).toBe('')
    expect(run.out).toEqual(['build_count=1', 'decline_count=0'])
  })
})
