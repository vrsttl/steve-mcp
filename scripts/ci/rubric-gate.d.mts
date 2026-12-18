// Types for rubric-gate.mjs, so the TypeScript tests type-check against it.

export interface RubricAnswers {
  operator_value: string
  frequency: 'daily' | 'weekly' | 'monthly' | 'rare'
  capability: 'new' | 'extend'
  tool: string
  risk: string
  api_budget: string
}

export interface GateEntry {
  operation: string
  slug: string
  decision: 'yes' | 'no'
  answers?: RubricAnswers
  reasoning: string
  excluded: boolean
}

export interface GateResult {
  build: GateEntry[]
  decline: GateEntry[]
  errors: string[]
}

export interface Candidates {
  added: string[]
  changed: string[]
}

export function slugFor(operation: string): string
export function gate(candidates: Candidates, judgment: unknown): GateResult
export function renderDeclineIssue(entries: GateEntry[], version: string): string
export function renderBuildBody(entry: GateEntry, version: string): string
export function main(
  argv: string[],
  io: { readFile(path: string): string; writeFile(path: string, text: string): void; stdout(line: string): void; stderr(line: string): void },
): 0 | 1
