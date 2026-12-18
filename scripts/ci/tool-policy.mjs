#!/usr/bin/env node
// Hard exclusions for steve-mcp tools (owner decision 2026-12-17, docs/tool-rubric.md):
//   1. no role or permission management: no tool for any /auth operation;
//   2. no tool that changes an existing order in place: the only order writes are creating a
//      new order and cancelling one (a change is cancel, verify, then create the next suffix).
// Used by the rubric gate, by test/tool-exclusions.test.ts, and from the trusted commit after
// every automated tool build:  node scripts/ci/tool-policy.mjs src
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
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

// The scan reads the TypeScript syntax tree, so comments, strings, template literals and regular
// expressions can neither hide a call nor fake one, and a path literal is classified by its
// runtime value (escapes decoded). A Steve method (GET, HEAD, POST, PUT, PATCH, DELETE) taken as
// a member (`api.POST`, `api?.['POST']`) must be called right there with a literal path:
// anything else (`const write = api.PATCH`, `(api.POST)(...)`, `const { POST } = api`, a call
// through a computed key such as `api[m](...)`) is reported as indirect, and a non-literal path
// as dynamic. TypeScript is loaded lazily, so the rubric gate can import
// exclusionReason from a lone copy of this file.
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])
const INDIRECT = 'a Steve method must be called directly with a literal path so the exclusion scan can check it'

function memberMethod(ts, node) {
  if (ts.isPropertyAccessExpression(node) && METHODS.has(node.name.text)) return node.name.text
  if (
    ts.isElementAccessExpression(node) &&
    (ts.isStringLiteral(node.argumentExpression) || ts.isNoSubstitutionTemplateLiteral(node.argumentExpression)) &&
    METHODS.has(node.argumentExpression.text)
  ) {
    return node.argumentExpression.text
  }
  return null
}

// The Steve client is always reached as `<x>.api` (ctx.steve.api, steve.api). Any use of it other
// than a literal method member (`api.POST`, `api['POST']`) can carry it to a call the scan cannot
// read (`const c = steve.api`, `steve.api[m].bind(...)`, `const { api } = steve`).
function isClientRef(ts, node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text === 'api'
  return ts.isElementAccessExpression(node) && literalKey(ts, node.argumentExpression) === 'api'
}

function literalKey(ts, key) {
  return ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key) ? key.text : null
}

function methodUses(ts, file) {
  const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const uses = []
  const visit = (node) => {
    if (isClientRef(ts, node) && !(memberMethod(ts, node.parent) && node.parent.expression === node)) {
      uses.push({ method: '<client>', indirect: true })
    }
    // `api[m](...)`: a computed key can name any method, so a call through it is never checked.
    if (
      ts.isElementAccessExpression(node) &&
      !ts.isStringLiteral(node.argumentExpression) &&
      !ts.isNoSubstitutionTemplateLiteral(node.argumentExpression) &&
      !ts.isNumericLiteral(node.argumentExpression) &&
      ts.isCallExpression(node.parent) &&
      node.parent.expression === node
    ) {
      uses.push({ method: '<computed>', indirect: true })
    }
    // `const { POST } = api` or `{ PATCH: write }`: the method leaves the call site.
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const key = node.propertyName ?? node.name
      // `{ ['PUT']: p }` names a method; `{ [k]: q }` can name any of them. Identifier, quoted and
      // computed literal keys are compared by their text, so `{ 'api': c }` is the client too.
      const literal = ts.isComputedPropertyName(key) ? key.expression : key
      const isName = ts.isStringLiteral(literal) || ts.isNoSubstitutionTemplateLiteral(literal) || (ts.isIdentifier(literal) && literal === key)
      if (!isName) uses.push({ method: '<computed>', indirect: true })
      else if (literal.text === 'api') uses.push({ method: '<client>', indirect: true })
      else if (METHODS.has(literal.text)) uses.push({ method: literal.text, indirect: true })
    }
    const method = memberMethod(ts, node)
    if (method) {
      const call = node.parent
      if (ts.isCallExpression(call) && call.expression === node) {
        const arg = call.arguments[0]
        const literal = arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))
        uses.push({ method, path: literal ? arg.text : null })
      } else {
        uses.push({ method, indirect: true })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return uses
}

export function scanSources(files) {
  const ts = createRequire(import.meta.url)('typescript')
  const violations = []
  for (const file of files) {
    for (const use of methodUses(ts, file)) {
      if (use.indirect) {
        violations.push({ path: file.path, call: `${use.method} <indirect>`, reason: INDIRECT })
        continue
      }
      if (use.path === null) {
        violations.push({ path: file.path, call: `${use.method} <dynamic>`, reason: DYNAMIC })
        continue
      }
      const reason = exclusionReason(`${use.method} ${use.path}`)
      if (reason) violations.push({ path: file.path, call: `${use.method} ${use.path}`, reason })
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
