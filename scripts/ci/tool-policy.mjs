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

// `api.POST(`, `api.POST (`, `api['POST'](` and `` api[`POST`]( ``; a method taken without a
// call right after it (`const write = api.PATCH`) is reported as indirect. Bracket access needs a
// receiver, so an array literal such as `['GET']` is not a method.
const METHODS = 'GET|HEAD|POST|PUT|PATCH|DELETE'
const CALL = new RegExp(
  `(?:\\.\\s*(${METHODS})\\b|(?<=[\\w$)\\]]\\s*)\\[\\s*(['"\`])(${METHODS})\\2\\s*\\])(?:\\s*\\(\\s*([^,)]*))?`,
  'g',
)
const INDIRECT = 'a Steve method must be called directly with a literal path so the exclusion scan can check it'

function literalPath(arg) {
  const match = /^(['"])([^'"]*)\1$/.exec(arg.trim()) ?? /^`([^`$]*)`$/.exec(arg.trim())
  if (!match) return null
  return match.length === 3 ? match[2] : match[1]
}

export function scanSources(files) {
  const violations = []
  for (const file of files) {
    for (const hit of file.text.matchAll(CALL)) {
      const method = hit[1] ?? hit[3]
      if (hit[4] === undefined) {
        violations.push({ path: file.path, call: `${method} <indirect>`, reason: INDIRECT })
        continue
      }
      const path = literalPath(hit[4])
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
