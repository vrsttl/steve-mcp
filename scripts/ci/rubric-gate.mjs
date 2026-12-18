#!/usr/bin/env node
// Rubric gate for the product-judgment step of .github/workflows/client-bump.yml.
//
//   node scripts/ci/rubric-gate.mjs --summary <client diff summary.json> --judgment <judgment.json>
//     --version <client version> --out <dir>
//
// Claude scores every added or changed endpoint against docs/tool-rubric.md and writes the
// judgment file. This trusted script checks it (only real candidates, every candidate judged,
// every rubric answer present and well-formed), turns any YES on a hard exclusion into a NO,
// and writes build.json (+ build-<slug>.md PR bodies) and decline.md (one issue body for all NOs).
// Prints build_count= and decline_count= for $GITHUB_OUTPUT. Exit 1 on an invalid judgment.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'

import { exclusionReason } from './tool-policy.mjs'

const FREQUENCIES = ['daily', 'weekly', 'monthly', 'rare']

// Readable, plus a short hash of the exact operation: `GET /delivery/{x}` and `GET /delivery-x`
// read the same once punctuation is dropped, and must never share a body, artifact or branch.
export function slugFor(operation) {
  const readable = operation
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `${readable}-${createHash('sha256').update(operation).digest('hex').slice(0, 8)}`
}

const isText = (v) => typeof v === 'string' && v.trim().length > 0

function validate(op, entry) {
  const errors = []
  if (entry.decision !== 'yes' && entry.decision !== 'no') errors.push(`${op}: decision must be "yes" or "no"`)
  const a = entry.answers
  if (!a || typeof a !== 'object') {
    errors.push(`${op}: answers are missing`)
  } else {
    if (!isText(a.operator_value)) errors.push(`${op}: operator_value is missing`)
    if (!FREQUENCIES.includes(a.frequency)) errors.push(`${op}: frequency must be one of ${FREQUENCIES.join(', ')}`)
    if (a.capability !== 'new' && a.capability !== 'extend') errors.push(`${op}: capability must be "new" or "extend"`)
    if (typeof a.tool !== 'string' || !/^[a-z][a-z0-9_]*$/.test(a.tool)) errors.push(`${op}: tool must be a snake_case name`)
    if (typeof a.risk !== 'string' || !/^(low|medium|high)\b/.test(a.risk)) errors.push(`${op}: risk must start with low, medium or high`)
    if (!isText(a.api_budget)) errors.push(`${op}: api_budget is missing`)
  }
  if (!isText(entry.reasoning)) errors.push(`${op}: reasoning is missing`)
  return errors
}

export function gate(candidates, judgment) {
  const fail = (errors) => ({ build: [], decline: [], errors })
  if (!judgment || typeof judgment !== 'object' || !Array.isArray(judgment.endpoints)) {
    return fail(['the judgment must be an object with an endpoints array'])
  }
  const all = [...new Set([...candidates.added, ...candidates.changed])]
  const errors = []
  const judged = new Map()
  judgment.endpoints.forEach((entry, i) => {
    if (!entry || typeof entry !== 'object') {
      errors.push(`entry ${i + 1} is not an object`)
      return
    }
    const op = entry.operation
    if (!all.includes(op)) {
      errors.push(`${op} is not an added or changed endpoint of this release`)
      return
    }
    if (judged.has(op)) {
      errors.push(`${op} is judged twice`)
      return
    }
    errors.push(...validate(op, entry))
    judged.set(op, entry)
  })
  const build = []
  const decline = []
  const missing = []
  for (const op of all) {
    const reason = exclusionReason(op)
    const entry = judged.get(op)
    if (!entry) {
      if (reason) decline.push({ operation: op, slug: slugFor(op), decision: 'no', reasoning: `Hard exclusion: ${reason}.`, excluded: true })
      // Only worth reporting once the judgment itself is well-formed.
      else if (errors.length === 0) missing.push(`${op} has no judgment`)
      continue
    }
    const base = { operation: op, slug: slugFor(op), answers: entry.answers }
    if (reason) {
      decline.push({ ...base, decision: 'no', excluded: true, reasoning: `Hard exclusion: ${reason}. (Judged ${entry.decision}: ${entry.reasoning})` })
    } else if (entry.decision === 'yes') {
      build.push({ ...base, decision: 'yes', excluded: false, reasoning: entry.reasoning })
    } else {
      decline.push({ ...base, decision: 'no', excluded: false, reasoning: entry.reasoning })
    }
  }
  errors.push(...missing)
  return errors.length > 0 ? fail(errors) : { build, decline, errors }
}

/** Claude's text: no @mentions, no table breaks. */
function inert(text) {
  return String(text)
    .replace(/@(?=\w)/g, '@​')
    .replace(/\|/g, '\\|')
    .replace(/\s*\n\s*/g, ' ')
}

function answersTable(entry) {
  const a = entry.answers
  const capability = a.capability === 'extend' ? 'extends an existing tool' : 'new'
  return [
    '| Question | Answer |',
    '|---|---|',
    `| Endpoint | \`${inert(entry.operation)}\` |`,
    `| Tool | \`${inert(a.tool)}\` (${capability}) |`,
    `| Operator value | ${inert(a.operator_value)} |`,
    `| Frequency | ${inert(a.frequency)} |`,
    `| Risk | ${inert(a.risk)} |`,
    `| API budget | ${inert(a.api_budget)} |`,
  ]
}

export function renderDeclineIssue(entries, version) {
  if (entries.length === 0) return ''
  const lines = [
    `Product judgment for @vrsttl/steve-api-client ${version}: these added or changed Steve endpoints get no steve-mcp tool (rubric: \`docs/tool-rubric.md\`). Closed as not planned, on record; reopen to reconsider.`,
  ]
  for (const e of entries) {
    lines.push('', `### \`${inert(e.operation)}\``, '', e.excluded ? '**Hard exclusion.**' : '**Decision: NO.**', '', inert(e.reasoning))
    if (e.answers) lines.push('', ...answersTable(e))
  }
  return `${lines.join('\n')}\n`
}

export function renderBuildBody(entry, version) {
  return `${[
    `Auto-built by the product-judgment step for @vrsttl/steve-api-client ${version} (rubric: \`docs/tool-rubric.md\`).`,
    '',
    '## Rubric answers',
    '',
    ...answersTable(entry),
    '',
    `**Reasoning:** ${inert(entry.reasoning)}`,
  ].join('\n')}\n`
}

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 2) args[argv[i].replace(/^--/, '')] = argv[i + 1]
  return args.summary && args.judgment && args.version && args.out ? args : null
}

export function main(argv, io) {
  const args = parseArgs(argv)
  if (!args) {
    io.stderr('usage: rubric-gate.mjs --summary <f> --judgment <f> --version <v> --out <dir>')
    return 1
  }
  const read = (path) => {
    try {
      return { ok: true, value: JSON.parse(io.readFile(path)) }
    } catch (err) {
      io.stderr(`rubric-gate: cannot read ${path}: ${err}`)
      return { ok: false }
    }
  }
  const summary = read(args.summary)
  if (!summary.ok) return 1
  const judgment = read(args.judgment)
  if (!judgment.ok) return 1
  const result = gate(summary.value.endpoints, judgment.value)
  if (result.errors.length > 0) {
    for (const e of result.errors) io.stderr(`rubric-gate: ${e}`)
    return 1
  }
  io.writeFile(
    `${args.out}/build.json`,
    `${JSON.stringify(result.build.map((e) => ({ slug: e.slug, branch: `tool/${args.version}/${e.slug}`, operation: e.operation, tool: e.answers.tool })))}\n`,
  )
  for (const e of result.build) io.writeFile(`${args.out}/build-${e.slug}.md`, renderBuildBody(e, args.version))
  io.writeFile(`${args.out}/decline.md`, renderDeclineIssue(result.decline, args.version))
  io.stdout(`build_count=${result.build.length}`)
  io.stdout(`decline_count=${result.decline.length}`)
  return 0
}

/* c8 ignore start */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2), {
    readFile: (p) => readFileSync(p, 'utf8'),
    writeFile: (p, text) => {
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, text)
    },
    stdout: (line) => process.stdout.write(`${line}\n`),
    stderr: (line) => process.stderr.write(`${line}\n`),
  })
}
/* c8 ignore stop */
