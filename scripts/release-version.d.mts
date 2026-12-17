// Types for release-version.mjs, so the TypeScript tests type-check against it.

export interface VersionSources {
  version: string
  packageVersion: string | null | undefined
  manifestVersion: string | null | undefined
  serverVersion: string | null | undefined
}

export interface ReleaseIo {
  root: string
  readFile(absolutePath: string): string
  stdout(line: string): void
  stderr(line: string): void
}

export function tagToVersion(tag: string): string | null
export function readServerVersion(source: string): string | null
export function findVersionErrors(sources: VersionSources): string[]
export function publishedVersions(json: string): string[]
export function main(argv: string[], io: ReleaseIo): 0 | 1
