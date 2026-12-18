// Types for sandbox-roundtrip.mjs, so the TypeScript tests type-check against it.

export interface RoundTripCall {
  tool: string
  args: Record<string, unknown>
  /** For a write tool: confirm the preview (sandbox only). */
  confirm?: boolean
}

export interface ToolAnswer {
  isError: boolean
  body: Record<string, unknown>
}

export interface StepResult {
  tool: string
  step: 'call' | 'preview' | 'confirm'
  ok: boolean
  code?: string
}

export function parseCalls(text: string): RoundTripCall[]
export function runCalls(calls: RoundTripCall[], callTool: (name: string, args: Record<string, unknown>) => Promise<ToolAnswer>): Promise<StepResult[]>
export function renderResults(results: StepResult[]): string[]
