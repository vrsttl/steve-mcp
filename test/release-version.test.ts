/** The release guard: a tag only publishes when it names a new version that every source agrees on. */

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  findVersionErrors,
  main,
  publishedVersions,
  readServerVersion,
  tagToVersion,
} from '../scripts/release-version.mjs'
import { SERVER_VERSION } from '../src/version.js'

import {
  driftedFiles,
  matchingFiles,
  npmVersionsWith,
  npmVersionsWithout,
  ROOT,
  VERSION_SOURCE,
} from './fixtures/release-version.fixture.js'

function run(argv: string[], files: Record<string, string>) {
  const out: string[] = []
  const err: string[] = []
  const code = main(argv, {
    root: ROOT,
    readFile: (path: string) => {
      if (!(path in files)) throw new Error(`ENOENT: ${path}`)
      return files[path]
    },
    stdout: (line: string) => out.push(line),
    stderr: (line: string) => err.push(line),
  })
  return { code, out, err }
}

describe('tagToVersion', () => {
  it('strips the v from a plain X.Y.Z tag, with or without refs/tags/', () => {
    expect(tagToVersion('v1.2.3')).toBe('1.2.3')
    expect(tagToVersion('refs/tags/v10.0.21')).toBe('10.0.21')
  })

  it('rejects tags that are not a plain release version', () => {
    for (const tag of ['1.2.3', 'v1.2', 'v1.2.3-rc.1', 'v01.2.3', 'v1.2.3.4', 'vx.y.z', '']) {
      expect(tagToVersion(tag), tag).toBeNull()
    }
  })
})

describe('readServerVersion', () => {
  it('reads SERVER_VERSION from src/version.ts', () => {
    expect(readServerVersion(VERSION_SOURCE)).toBe('1.2.3')
  })

  it('returns null when the constant is missing', () => {
    expect(readServerVersion("export const SERVER_NAME = 'steve-mcp'\n")).toBeNull()
  })
})

describe('findVersionErrors', () => {
  it('passes when all three sources equal the tag', () => {
    expect(
      findVersionErrors({ version: '1.2.3', packageVersion: '1.2.3', manifestVersion: '1.2.3', serverVersion: '1.2.3' }),
    ).toEqual([])
  })

  it('names every source that differs from the tag', () => {
    expect(
      findVersionErrors({ version: '1.2.3', packageVersion: '1.2.3', manifestVersion: '1.2.2', serverVersion: null }),
    ).toEqual([
      'mcpb/manifest.json version is 1.2.2, the tag says 1.2.3',
      'src/version.ts SERVER_VERSION is missing, the tag says 1.2.3',
    ])
  })
})

describe('publishedVersions', () => {
  it('reads the array npm prints for a package with several versions', () => {
    expect(publishedVersions(npmVersionsWithout)).toEqual(['0.0.0-stage', '0.1.0', '1.2.2'])
  })

  it('reads the bare string npm prints for a package with one version', () => {
    expect(publishedVersions('"0.1.0"')).toEqual(['0.1.0'])
  })

  it('throws on anything else, so an unreadable answer never counts as "not published"', () => {
    expect(() => publishedVersions('{"error":{"code":"E404"}}')).toThrow(/npm versions/)
    expect(() => publishedVersions('not json')).toThrow()
  })
})

describe('main', () => {
  it('prints the version when the tag and every source agree', () => {
    expect(run(['v1.2.3'], matchingFiles)).toEqual({ code: 0, out: ['1.2.3'], err: [] })
  })

  it('fails with one line per drifted source', () => {
    const { code, out, err } = run(['v1.2.3'], driftedFiles)
    expect(code).toBe(1)
    expect(out).toEqual([])
    expect(err).toEqual([
      'check-release-version: mcpb/manifest.json version is 1.2.2, the tag says 1.2.3',
      'check-release-version: src/version.ts SERVER_VERSION is 1.2.2, the tag says 1.2.3',
    ])
  })

  it('fails on a missing or malformed tag', () => {
    expect(run([], matchingFiles)).toMatchObject({ code: 1, err: [expect.stringMatching(/usage/i)] })
    expect(run(['v1.2.3-rc.1'], matchingFiles)).toMatchObject({
      code: 1,
      err: ['check-release-version: tag "v1.2.3-rc.1" is not vX.Y.Z'],
    })
  })

  it('passes --npm-versions when the version is not on npm yet', () => {
    const files = { ...matchingFiles, '/work/versions.json': npmVersionsWithout }
    expect(run(['v1.2.3', '--npm-versions', '/work/versions.json'], files)).toEqual({ code: 0, out: ['1.2.3'], err: [] })
  })

  it('fails --npm-versions when the version is already on npm', () => {
    const files = { ...matchingFiles, '/work/versions.json': npmVersionsWith }
    expect(run(['v1.2.3', '--npm-versions', '/work/versions.json'], files)).toEqual({
      code: 1,
      out: [],
      err: ['check-release-version: steve-mcp@1.2.3 is already on npm'],
    })
  })

  it('fails when --npm-versions has no file or an unreadable one', () => {
    expect(run(['v1.2.3', '--npm-versions'], matchingFiles)).toMatchObject({ code: 1, err: [expect.stringMatching(/usage/i)] })
    expect(run(['v1.2.3', '--npm-versions', '/work/missing.json'], matchingFiles)).toMatchObject({
      code: 1,
      err: [expect.stringMatching(/^check-release-version: .*ENOENT/)],
    })
  })

  it('fails on an unknown argument', () => {
    expect(run(['v1.2.3', '--force'], matchingFiles)).toMatchObject({ code: 1, err: [expect.stringMatching(/usage/i)] })
  })
})

describe('scripts/check-release-version.mjs', () => {
  const script = fileURLToPath(new URL('../scripts/check-release-version.mjs', import.meta.url))
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'))

  it('accepts the tag of the version this checkout carries', () => {
    expect(pkg.version).toBe(SERVER_VERSION)
    const result = spawnSync(process.execPath, [script, `v${pkg.version}`], { encoding: 'utf8' })
    expect(result).toMatchObject({ status: 0, stdout: `${pkg.version}\n`, stderr: '' })
  })

  it('exits 1 for any other tag', () => {
    const result = spawnSync(process.execPath, [script, 'v999.0.0'], { encoding: 'utf8' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('the tag says 999.0.0')
  })
})
