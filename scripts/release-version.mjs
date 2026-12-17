// Release guard used by .github/workflows/release.yml (CLI: check-release-version.mjs).
// A vX.Y.Z tag may only publish X.Y.Z when package.json, mcpb/manifest.json and
// SERVER_VERSION all say X.Y.Z and, with --npm-versions, npm does not have it yet.

import { resolve } from 'node:path'

const PREFIX = 'check-release-version'
const USAGE = `${PREFIX}: usage: check-release-version.mjs vX.Y.Z [--npm-versions <npm view versions --json output>]`

/** `v1.2.3` or `refs/tags/v1.2.3` to `1.2.3`; null for anything that is not a plain release version. */
export function tagToVersion(tag) {
  const match = /^(?:refs\/tags\/)?v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.exec(tag)
  return match ? match[1] : null
}

/** The SERVER_VERSION string literal in src/version.ts, or null. */
export function readServerVersion(source) {
  const match = /export const SERVER_VERSION = '([^']*)'/.exec(source)
  return match ? match[1] : null
}

/** One message per version source that differs from the tag. */
export function findVersionErrors({ version, packageVersion, manifestVersion, serverVersion }) {
  const sources = [
    ['package.json version', packageVersion],
    ['mcpb/manifest.json version', manifestVersion],
    ['src/version.ts SERVER_VERSION', serverVersion],
  ]
  return sources
    .filter(([, value]) => value !== version)
    .map(([name, value]) => `${name} is ${value ?? 'missing'}, the tag says ${version}`)
}

/** Parses `npm view <pkg> versions --json`: an array, or a bare string for a single version. */
export function publishedVersions(json) {
  const value = JSON.parse(json)
  if (typeof value === 'string') return [value]
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value
  throw new Error(`unexpected npm versions output: ${json.slice(0, 200)}`)
}

/**
 * Exit code 0 prints the version on stdout; 1 prints the reasons on stderr.
 * io: { root, readFile(absolutePath), stdout(line), stderr(line) }
 */
export function main(argv, io) {
  const fail = (lines) => {
    for (const line of lines) io.stderr(line.startsWith(`${PREFIX}:`) ? line : `${PREFIX}: ${line}`)
    return 1
  }
  const [tag, flag, versionsFile, ...rest] = argv
  if (tag === undefined || rest.length > 0) return fail([USAGE])
  if (flag !== undefined && (flag !== '--npm-versions' || versionsFile === undefined)) return fail([USAGE])

  const version = tagToVersion(tag)
  if (version === null) return fail([`tag "${tag}" is not vX.Y.Z`])

  try {
    const read = (path) => io.readFile(resolve(io.root, path))
    const errors = findVersionErrors({
      version,
      packageVersion: JSON.parse(read('package.json')).version,
      manifestVersion: JSON.parse(read('mcpb/manifest.json')).version,
      serverVersion: readServerVersion(read('src/version.ts')),
    })
    if (errors.length > 0) return fail(errors)

    if (flag !== undefined && publishedVersions(io.readFile(resolve(versionsFile))).includes(version)) {
      return fail([`steve-mcp@${version} is already on npm`])
    }
  } catch (error) {
    return fail([error.message])
  }

  io.stdout(version)
  return 0
}
