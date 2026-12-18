/**
 * Hard exclusions (owner decision 2026-12-17, docs/tool-rubric.md): no tool for role or
 * permission management (/auth), and no tool that changes an existing order in place (only
 * create and cancel). The scan runs over every tool source and every registered tool, so an
 * auto-built tool that breaks the rule fails CI.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { ALLOWED_ORDER_WRITES, exclusionReason, main, scanSources, scanToolNames } from '../scripts/ci/tool-policy.mjs'
import { TOOLS } from '../src/tools/registry.js'
import { badSource, cleanSource, evasiveSource } from './fixtures/tool-policy.fixture.js'

const root = join(import.meta.dirname, '..')

function sources(dir: string): { path: string; text: string }[] {
  return readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts'))
    .map((f) => ({ path: `${dir}/${f}`, text: readFileSync(join(root, dir, f), 'utf8') }))
}

describe('the registered tools', () => {
  it('call no excluded endpoint and build no Steve path dynamically', () => {
    expect(scanSources(sources('src'))).toEqual([])
  })

  it('include nothing that reads as role or permission management', () => {
    expect(scanToolNames(TOOLS)).toEqual([])
  })
})

describe('exclusionReason', () => {
  it.each([
    'GET /auth/role',
    'POST /auth/role/{roleCode}',
    'DELETE /auth/permission-role',
    'GET /auth/permission',
    'PATCH /order/{orderNumber}',
    'POST /order/{orderNumber}/partial-delivery',
    'POST /order/{orderNumber}/cancel-open-order-items',
    'POST /order/{orderNumber}/cancel-unavailable-order-items',
    'POST /order/{orderNumber}/reconsign',
    'POST /order/{orderNumber}/redact',
    'PUT /order/{number}',
    'DELETE /order/{orderNumber}',
  ])('excludes %s', (op) => {
    expect(exclusionReason(op)).toMatch(/never|in place/)
  })

  it.each([
    'POST /order/{orderNumber}',
    'POST /order/{orderNumber}/cancel',
    'GET /order/{orderNumber}',
    'GET /order',
    'PATCH /product/{productNumber}',
    'PATCH /shop/{shopId}',
    'DELETE /product-draft/{productDraftId}',
    'GET /authority',
  ])('allows %s', (op) => {
    expect(exclusionReason(op)).toBeNull()
  })

  it('names only create and cancel as allowed order writes', () => {
    expect(ALLOWED_ORDER_WRITES).toEqual(['POST /order/{orderNumber}', 'POST /order/{orderNumber}/cancel'])
  })
})

describe('scanSources', () => {
  it('accepts create, cancel, reads and other writes', () => {
    expect(scanSources([cleanSource])).toEqual([])
  })

  it('flags excluded calls, multi-line calls and dynamic paths', () => {
    const found = scanSources([badSource])
    expect(found.map((v) => v.call)).toEqual([
      'PATCH /order/{orderNumber}',
      'POST /order/{orderNumber}/partial-delivery',
      'GET /auth/role',
      'DELETE <dynamic>',
      'POST <dynamic>',
    ])
    expect(found.every((v) => v.path === 'src/tools/bad.ts')).toBe(true)
    expect(found[3].reason).toMatch(/string literal/)
  })
})

describe('scanSources against evasive call forms', () => {
  it('sees spaced and bracketed calls and flags a method taken without calling it', () => {
    expect(scanSources([evasiveSource]).map((v) => v.call)).toEqual([
      'POST /auth/role',
      'DELETE /auth/role/{roleCode}',
      'PATCH /order/{orderNumber}',
      'PATCH <indirect>',
    ])
  })
})

describe('scanSources against optional chaining and comments', () => {
  it('sees bracket calls after ?. and after a comment', () => {
    const text = "await api?.['POST']('/auth/role', {})\nawait api /* why */ ['DELETE']('/auth/role/{roleCode}', {})"
    expect(scanSources([{ path: 'src/tools/x.ts', text }]).map((v) => v.call)).toEqual(['POST /auth/role', 'DELETE /auth/role/{roleCode}'])
  })
})

describe('scanSources against comments inside the call', () => {
  it('sees a method with a comment inside the member access or the argument list', () => {
    const text = [
      "await api./* c */POST('/auth/role', {})",
      "await api[/* c */'POST']('/auth/role', {})",
      "await api.// c\n  DELETE('/auth/role/{roleCode}', {})",
      "await api.PATCH(/* c */ '/order/{orderNumber}', {})",
    ].join('\n')
    expect(scanSources([{ path: 'src/tools/c.ts', text }]).map((v) => v.call)).toEqual([
      'POST /auth/role',
      'POST /auth/role',
      'DELETE /auth/role/{roleCode}',
      'PATCH /order/{orderNumber}',
    ])
  })

  it('keeps comment markers inside strings, templates and regular expressions as they are', () => {
    const text = [
      "const u = 'http://x/*'",
      'const t = `a ${"//"} b`',
      'const r = /\/\*[\/]/g',
      "await api.GET('/delivery', {})",
      '// await api.PATCH(x)',
      '/* await api.DELETE(y) */',
    ].join('\n')
    expect(scanSources([{ path: 'src/tools/s.ts', text }])).toEqual([])
  })
})

describe('scanSources against regular expressions that contain comment markers', () => {
  it('reads a regex after a control statement or an assignment as a regex, not a comment', () => {
    const text = [
      "if (ready) /[/*]/.test(value); api.POST('/auth/a')",
      "while (x) /[/*]/.exec(v); for await (const y of z) /[/*]/.test(y); api.POST('/auth/b')",
      "const r = /[/*]/; api.POST('/auth/c')",
      "const q = f(a) / b /* note */; api.POST('/auth/d')",
      "const k = obj. if(ready) / divisor /* api.POST('/auth/hidden') */; const m = o?.while(x) / 2 // api.PATCH(y)",
      'const n = 1.',
      "if (x) /[/*]/.test(s); api.POST('/auth/e')",
      'debugger',
      "/[/*]/.test('a'); api./* c */POST('/auth/f', {})",
    ].join('\n')
    expect(scanSources([{ path: 'src/tools/r.ts', text }]).map((v) => v.call)).toEqual([
      'POST /auth/a',
      'POST /auth/b',
      'POST /auth/c',
      'POST /auth/d',
      'POST /auth/e',
      'POST /auth/f',
    ])
  })
})

describe('scanSources against escaped paths', () => {
  it('classifies a path literal by its runtime value, escapes decoded', () => {
    const text = "await api.POST('/\\x61uth/role', {})\nawait api.GET(`/\\u0061uth`, {})"
    expect(scanSources([{ path: 'src/tools/e.ts', text }]).map((v) => v.call)).toEqual(['POST /auth/role', 'GET /auth'])
  })
})

describe('scanSources against computed and destructured methods', () => {
  it('rejects a computed method key, decodes an escaped literal key, and flags a destructured method', () => {
    const text = [
      "const m = 'POST'",
      "await steve.api[m]('/auth/role', { body: {} })",
      "await steve.api['POS\\x54']('/auth/role', { body: {} })",
      'const { POST } = steve.api',
      "const { PATCH: write } = steve.api",
      "await POST('/auth/role', { body: {} })",
      "const { 'DELETE': d } = steve.api",
      "const { ['PUT']: p } = steve.api",
      'const { [k]: q } = steve.api',
      'const { [a + b]: r } = steve.api',
    ].join('\n')
    expect(scanSources([{ path: 'src/tools/k.ts', text }]).map((v) => v.call)).toEqual([
      // the client used as a value is flagged on its own as well (see below)
      '<computed> <indirect>',
      '<client> <indirect>',
      'POST /auth/role',
      'POST <indirect>',
      '<client> <indirect>',
      'PATCH <indirect>',
      '<client> <indirect>',
      'DELETE <indirect>',
      '<client> <indirect>',
      'PUT <indirect>',
      '<client> <indirect>',
      '<computed> <indirect>',
      '<client> <indirect>',
      '<computed> <indirect>',
      '<client> <indirect>',
    ])
  })

  it('leaves ordinary indexing and destructuring alone', () => {
    const text = 'const first = items[0]\nconst v = map[key]\nconst { data, error } = await api.GET(`/delivery`, {})'
    expect(scanSources([{ path: 'src/tools/ok.ts', text }])).toEqual([])
  })
})

describe('scanSources against the client used as a value', () => {
  it('flags any use of the client other than a literal method member', () => {
    const text = [
      "const m = 'POST'",
      'const send = steve.api[m].bind(steve.api)',
      "await send('/auth/role', { body: {} })",
      'const client = ctx.steve.api',
      "const viaString = steve['api']",
      'const { api } = steve',
      "const { 'api': quoted } = steve",
      "const { ['api']: computed } = steve",
      "await ctx.steve.api.GET('/delivery', {})",
      "await steve['api']['GET']('/product', {})",
    ].join('\n')
    expect(scanSources([{ path: 'src/tools/v.ts', text }]).map((v) => v.call)).toEqual([
      '<client> <indirect>',
      '<client> <indirect>',
      '<client> <indirect>',
      '<client> <indirect>',
      '<client> <indirect>',
      '<client> <indirect>',
      '<client> <indirect>',
    ])
  })
})

describe('scanSources against text that only looks like a call', () => {
  it('ignores calls inside strings and comments', () => {
    const text = "const doc = 'api.PATCH(\\'/order/{orderNumber}\\')'\n// api.DELETE('/auth/role')\nconst t = `api.POST('/auth')`"
    expect(scanSources([{ path: 'src/tools/doc.ts', text }])).toEqual([])
  })
})

describe('scanSources against plain data', () => {
  it('does not read an array of method names as a Steve call', () => {
    const text =
      "const methods = ['GET', 'POST']\nconst read = [`GET`]\nexport const list = ( ['DELETE'] )\nfunction f() { return ['GET'] }\nconst t = ok ? ['PUT'] : []"
    expect(scanSources([{ path: 'src/tools/data.ts', text }])).toEqual([])
  })
})

describe('scanToolNames', () => {
  it('flags role and permission tools by name or title', () => {
    expect(
      scanToolNames([
        { name: 'role_create', title: 'Create a role' },
        { name: 'user_access', title: 'Change permissions' },
        { name: 'order_get', title: 'Look up an order' },
      ]),
    ).toEqual(['role_create', 'user_access'])
  })
})

describe('main', () => {
  const io = (files: { path: string; text: string }[]) => {
    const out: string[] = []
    const err: string[] = []
    return { out, err, io: { listTs: () => files, stdout: (l: string) => out.push(l), stderr: (l: string) => err.push(l) } }
  }

  it('exits 0 and says so for clean sources', () => {
    const run = io([cleanSource])
    expect(main(['src'], run.io)).toBe(0)
    expect(run.out).toEqual(['tool-policy: no excluded endpoint in src'])
  })

  it('exits 1 and lists every violation', () => {
    const run = io([badSource])
    expect(main(['src'], run.io)).toBe(1)
    expect(run.err).toHaveLength(5)
    expect(run.err[0]).toMatch(/^src\/tools\/bad\.ts: PATCH \/order\/\{orderNumber\}: /)
  })

  it('needs a directory', () => {
    const run = io([])
    expect(main([], run.io)).toBe(1)
    expect(run.err).toEqual(['usage: tool-policy.mjs <src-dir>'])
  })
})
