// Types for tool-policy.mjs, so the TypeScript tests type-check against it.

export interface SourceFile {
  path: string
  text: string
}

export interface Violation {
  path: string
  call: string
  reason: string
}

export const ALLOWED_ORDER_WRITES: readonly string[]
/** Why "METHOD /path" may never become a tool, or null when it may. */
export function exclusionReason(operation: string): string | null
/** Every Steve API call in the sources that is excluded or whose path is not a string literal. */
export function scanSources(files: readonly SourceFile[]): Violation[]
/** Tool names or titles that read as role or permission management. */
export function scanToolNames(tools: readonly { name: string; title: string }[]): string[]
export function main(argv: string[], io: { listTs(dir: string): SourceFile[]; stdout(line: string): void; stderr(line: string): void }): 0 | 1
export function stripComments(text: string): string
