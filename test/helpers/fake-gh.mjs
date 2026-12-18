#!/usr/bin/env node
// Stand-in for the `gh` CLI in script tests. FAKE_GH_RULES points to a JSON array of
// { "match": "<regex on the joined argv>", "stdout": "<text>", "exit": 0 }; the first matching
// rule answers. Every call is appended to FAKE_GH_LOG (one argv per line, joined by spaces).
import { appendFileSync, readFileSync } from 'node:fs'

const argv = process.argv.slice(2).join(' ')
appendFileSync(process.env.FAKE_GH_LOG, `${argv}\n`)
const rules = JSON.parse(readFileSync(process.env.FAKE_GH_RULES, 'utf8'))
const rule = rules.find((r) => new RegExp(r.match).test(argv))
if (!rule) {
  process.stderr.write(`fake gh: no rule for: ${argv}\n`)
  process.exit(97)
}
process.stdout.write(rule.stdout ?? '')
process.exit(rule.exit ?? 0)
