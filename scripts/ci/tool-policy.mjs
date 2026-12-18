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
const DYNAMIC = 'the path must be a plain string literal (no escapes, no interpolation) so the exclusion scan can check it'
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

// Comments blanked to spaces (newlines kept, so indexes still line up), so `api./* x */POST(` or
// `api[// x\n'POST'](` cannot hide a call. Strings, template literals (with nested `${}`) and
// regular expression literals are kept as written, comment markers inside them included.
const REGEX_AFTER = /(?:^|[=(,[:;{}?!&|+\-*%<>~^]|=>|(?:^|[^\w$])(?:return|typeof|case|yield|await|void|in|of|throw|else|do|delete|new|instanceof))$/

// `if (x) /re/`: a `)` closing the head of if/while/for/with is followed by a statement, so a `/`
// right after it starts a regex; after any other `)` it is division.
// A member named like a keyword (`obj. if(x)`, `o?.while(x)`) is a call, not a control head.
const CONTROL_HEAD = /(?:^|[^\w$])(if|while|for\s+await|for|with)$/

// `1.` is a number, not member access, so `1.\nif (x)` keeps its control head.
const DECIMAL_END = /(?:^|[^\w$.])\d+\.$/

function isControlHead(before) {
  const m = CONTROL_HEAD.exec(before)
  if (m === null) return false
  const prefix = before.slice(0, before.length - m[1].length).trimEnd()
  return !prefix.endsWith('.') || DECIMAL_END.test(prefix)
}

export function stripComments(text) {
  let out = ''
  let i = 0
  const parens = [] // per open `(`: whether it opens a control-statement head
  let controlCloseAt = -1 // index in `out` of the last `)` that closed a control head
  const braces = [] // one entry per open `${`: the code brace depth to return to the template at
  let depth = 0
  const blank = (s) => s.replace(/[^\n]/g, ' ')
  const skipQuoted = (quote) => {
    let j = i + 1
    while (j < text.length && text[j] !== quote && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1
    return Math.min(j + 1, text.length)
  }
  const skipTemplate = (from) => {
    // from: index just after the opening backtick or the closing `}` of a `${}`
    let j = from
    while (j < text.length) {
      if (text[j] === '\\') j += 2
      else if (text[j] === '`') return { end: j + 1, open: false }
      else if (text[j] === '$' && text[j + 1] === '{') return { end: j + 2, open: true }
      else j += 1
    }
    return { end: text.length, open: false }
  }
  const template = (from) => {
    const t = skipTemplate(from)
    out += text.slice(i, t.end)
    i = t.end
    if (t.open) {
      braces.push(depth)
      depth += 1
    }
  }
  const regexCanStart = () => {
    const before = out.trimEnd()
    return REGEX_AFTER.test(before) || before.length - 1 === controlCloseAt
  }
  while (i < text.length) {
    const c = text[i]
    const next = text[i + 1]
    if (c === '/' && next === '/') {
      const end = text.indexOf('\n', i)
      const stop = end === -1 ? text.length : end
      out += blank(text.slice(i, stop))
      i = stop
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2)
      const stop = end === -1 ? text.length : end + 2
      out += blank(text.slice(i, stop))
      i = stop
    } else if (c === "'" || c === '"') {
      const end = skipQuoted(c)
      out += text.slice(i, end)
      i = end
    } else if (c === '`') {
      template(i + 1)
    } else if (c === '/' && regexCanStart()) {
      let j = i + 1
      let inClass = false
      while (j < text.length && text[j] !== '\n') {
        if (text[j] === '\\') j += 2
        else if (text[j] === '[') { inClass = true; j += 1 }
        else if (text[j] === ']') { inClass = false; j += 1 }
        else if (text[j] === '/' && !inClass) { j += 1; break }
        else j += 1
      }
      out += text.slice(i, j)
      i = j
    } else if (c === '(') {
      parens.push(isControlHead(out.trimEnd()))
      out += c
      i += 1
    } else if (c === ')') {
      if (parens.pop()) controlCloseAt = out.length
      out += c
      i += 1
    } else if (c === '{') {
      depth += 1
      out += c
      i += 1
    } else if (c === '}') {
      depth -= 1
      if (braces.length > 0 && braces[braces.length - 1] === depth) {
        braces.pop()
        out += c
        i += 1
        template(i)
      } else {
        out += c
        i += 1
      }
    } else {
      out += c
      i += 1
    }
  }
  return out
}

function methodUses(source) {
  const text = stripComments(source)
  const uses = []
  for (const m of text.matchAll(DOT)) uses.push({ index: m.index, method: m[1], arg: m[2] })
  for (const m of text.matchAll(BRACKET)) {
    if (!isArrayLiteral(text, m.index)) uses.push({ index: m.index, method: m[2], arg: m[3] })
  }
  return uses.sort((x, y) => x.index - y.index)
}

const INDIRECT = 'a Steve method must be called directly with a literal path so the exclusion scan can check it'

function literalPath(arg) {
  // No escapes: `'/\\x61uth'` is `/auth` at runtime, so its raw text must not be classified.
  if (arg.includes('\\')) return null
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
