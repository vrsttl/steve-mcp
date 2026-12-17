/** The hosted server is gone: nothing may still import or depend on its parts. */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

function filesUnder(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const rel = join(dir, name)
    return statSync(join(ROOT, rel)).isDirectory() ? filesUnder(rel) : [rel]
  })
}

const HOSTED_IMPORTS = [
  'agents',
  '@cloudflare/workers-oauth-provider',
  'cloudflare:workers',
  'wrangler',
  'kv-token-store',
  'store/',
  'web/',
  'adapters/rest',
  'adapters/openapi',
  'crypto.js',
  'email.js',
  'services.js',
  'rate-limit',
]

describe('hosted leftovers', () => {
  it('no source or test file imports a removed module or uses Workers bindings', () => {
    const files = [...filesUnder('src'), ...filesUnder('test')].filter((f) => f.endsWith('.ts') && f !== join('test', 'leftovers.test.ts'))
    for (const file of files) {
      const text = readFileSync(join(ROOT, file), 'utf8')
      const imports = [...text.matchAll(/from '([^']+)'/g)].map((m) => m[1])
      for (const spec of imports) {
        for (const hosted of HOSTED_IMPORTS) {
          expect(spec === hosted || spec.includes(`/${hosted}`) || spec.startsWith(`${hosted}/`), `${file} imports ${spec}`).toBe(false)
        }
      }
      expect(text, file).not.toMatch(/\b(D1Database|KVNamespace|ExecutionContext)\b/)
    }
  })

  it('every relative import resolves to a file', () => {
    for (const file of [...filesUnder('src'), ...filesUnder('test')].filter((f) => f.endsWith('.ts'))) {
      const text = readFileSync(join(ROOT, file), 'utf8')
      for (const [, spec] of text.matchAll(/from '(\.{1,2}\/[^']+)'/g)) {
        const target = join(ROOT, file, '..', spec.replace(/\.js$/, '.ts'))
        expect(existsSync(target), `${file} -> ${spec}`).toBe(true)
      }
    }
  })

  it('package.json has no hosted dependencies or scripts', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    const deps = { ...pkg.dependencies, ...pkg.devDependencies }
    for (const name of ['wrangler', 'agents', '@cloudflare/workers-oauth-provider', '@readme/openapi-parser']) {
      expect(deps[name], name).toBeUndefined()
    }
    expect(JSON.stringify(pkg.scripts)).not.toContain('wrangler')
    for (const gone of ['wrangler.jsonc', 'worker-configuration.d.ts', 'migrations']) expect(existsSync(join(ROOT, gone)), gone).toBe(false)
  })
})
