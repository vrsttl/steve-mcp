#!/usr/bin/env node
// Hard exclusions for steve-mcp tools (owner decision 2026-12-17, docs/tool-rubric.md):
//   1. no role or permission management: no tool for any /auth operation;
//   2. no tool that changes an existing order in place: the only order writes are creating a
//      new order and cancelling one (a change is cancel, verify, then create the next suffix).
// Used by the rubric gate, by test/tool-exclusions.test.ts, and from the trusted commit after
// every automated tool build:  node scripts/ci/tool-policy.mjs src
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const ALLOWED_ORDER_WRITES = ['POST /order/{orderNumber}', 'POST /order/{orderNumber}/cancel']

const AUTH = 'role and permission management (/auth) is never built as a tool'
const ORDER_IN_PLACE =
  'changes an existing order in place; orders are immutable, a change is cancel, verify, then create a new order with the next suffix and orderNotes'
const DYNAMIC = 'the path must be a string literal so the exclusion scan can check it'
const READS = new Set(['GET', 'HEAD'])

export function exclusionReason(operation) {
  const [method, path = ''] = operation.trim().split(/\s+/, 2)
  const upper = method.toUpperCase()
  if (path === '/auth' || path.startsWith('/auth/')) return AUTH
  const order = /^\/order\/\{[^}]+\}(\/.*)?$/.exec(path)
  if (order && !READS.has(upper)) {
    const normalised = `${upper} /order/{orderNumber}${order[1] ?? ''}`
    if (!ALLOWED_ORDER_WRITES.includes(normalised)) return ORDER_IN_PLACE
  }
  return null
}

// Dot calls (`api.POST(`, `api.POST (`) and bracket calls (`api['POST'](`, `` api[`POST`]( ``,
// `api?.['POST'](`, `api /* x */ ['POST'](`). A method taken without a call right after it
// (`const write = api.PATCH`) is reported as indirect. A bracket counts as access unless what
// precedes it makes it an array literal (an operator, an opening bracket, a keyword such as
// `return`), so the scan fails closed on anything unusual.
const METHODS = 'GET|HEAD|POST|PUT|PATCH|DELETE'
const DOT = new RegExp(`\\.\\s*(${METHODS})\\b(?:\\s*\\(\\s*([^,)]*))?`, 'g')
const BRACKET = new RegExp(`\\[\\s*(['"\`])(${METHODS})\\1\\s*\\](?:\\s*\\(\\s*([^,)]*))?`, 'g')
const LITERAL_AFTER_TOKEN = /(?:=>|[=(,[:;{?!&|+\-*%<>~^])$/
const LITERAL_AFTER_KEYWORD = /(?:^|[^\w$])(?:return|typeof|case|yield|await|void|in|of|throw|else|do|delete|new|instanceof)$/

function isArrayLiteral(text, index) {
  const before = text.slice(0, index).trimEnd()
  return before === '' || LITERAL_AFTER_TOKEN.test(before) || LITERAL_AFTER_KEYWORD.test(before)
}

function methodUses(text) {
  const uses = []
  for (const m of text.matchAll(DOT)) uses.push({ index: m.index, method: m[1], arg: m[2] })
  for (const m of text.matchAll(BRACKET)) {
    if (!isArrayLiteral(text, m.index)) uses.push({ index: m.index, method: m[2], arg: m[3] })
  }
  return uses.sort((x, y) => x.index - y.index)
}

const INDIRECT = 'a Steve method must be called directly with a literal path so the exclusion scan can check it'

function literalPath(arg) {
  const match = /^(['"])([^'"]*)\1$/.exec(arg.trim()) ?? /^`([^`$]*)`$/.exec(arg.trim())
  if (!match) return null
  return match.length === 3 ? match[2] : match[1]
}

export function scanSources(files) {
  const violations = []
  for (const file of files) {
    for (const { method, arg } of methodUses(file.text)) {
      if (arg === undefined) {
        violations.push({ path: file.path, call: `${method} <indirect>`, reason: INDIRECT })
        continue
      }
      const path = literalPath(arg)
      if (path === null) {
        violations.push({ path: file.path, call: `${method} <dynamic>`, reason: DYNAMIC })
        continue
      }
      const reason = exclusionReason(`${method} ${path}`)
      if (reason) violations.push({ path: file.path, call: `${method} ${path}`, reason })
    }
  }
  return violations
}

const ROLE_WORDS = /(^|[^a-z])(roles?|permissions?)([^a-z]|$)/i

export function scanToolNames(tools) {
  return tools.filter((t) => ROLE_WORDS.test(t.name) || ROLE_WORDS.test(t.title)).map((t) => t.name)
}

export function main(argv, io) {
  const dir = argv[0]
  if (!dir) {
    io.stderr('usage: tool-policy.mjs <src-dir>')
    return 1
  }
  const violations = scanSources(io.listTs(dir))
  if (violations.length === 0) {
    io.stdout(`tool-policy: no excluded endpoint in ${dir}`)
    return 0
  }
  for (const v of violations) io.stderr(`${v.path}: ${v.call}: ${v.reason}`)
  return 1
}

/* c8 ignore start */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2), {
    listTs: (dir) =>
      readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((f) => f.endsWith('.ts'))
        .map((f) => ({ path: join(dir, f), text: readFileSync(join(dir, f), 'utf8') })),
    stdout: (line) => process.stdout.write(`${line}\n`),
    stderr: (line) => process.stderr.write(`${line}\n`),
  })
}
/* c8 ignore stop */
