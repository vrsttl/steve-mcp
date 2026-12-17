/** The MCP Bundle manifest must stay in step with the package, the tools and the env contract. */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { parseConfig } from '../src/config.js'
import { TOOLS } from '../src/tools/registry.js'
import { SERVER_NAME } from '../src/version.js'

const read = (path: string) => JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8'))
const manifest = read('../mcpb/manifest.json')
const pkg = read('../package.json')

interface UserConfigField {
  type: string
  sensitive?: boolean
  required?: boolean
  default?: unknown
}

/** What the bundle host passes when the user filled `values` and left the rest empty. */
function hostEnv(values: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [name, template] of Object.entries(manifest.server.mcp_config.env as Record<string, string>)) {
    env[name] = template.replace(/\$\{user_config\.([^}]+)\}/g, (whole, key: string) => {
      const field = manifest.user_config[key] as UserConfigField | undefined
      if (values[key] !== undefined) return values[key]
      return field?.default !== undefined ? String(field.default) : whole
    })
  }
  return env
}

describe('mcpb/manifest.json', () => {
  it('matches the package name, version and Node requirement', () => {
    expect(manifest.manifest_version).toBe('0.3')
    expect(manifest.name).toBe(SERVER_NAME)
    expect(manifest.version).toBe(pkg.version)
    expect(manifest.license).toBe(pkg.license)
    expect(manifest.compatibility.runtimes.node).toBe(pkg.engines.node)
    expect(manifest.server).toMatchObject({
      type: 'node',
      entry_point: 'server/steve-mcp.js',
      mcp_config: { command: 'node', args: ['${__dirname}/server/steve-mcp.js'] },
    })
  })

  it('ships the MIT licence text inside the packed bundle directory', () => {
    const text = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
    expect(text('../mcpb/LICENSE')).toBe(text('../LICENSE'))
  })

  it('lists every registry tool', () => {
    expect(manifest.tools.map((t: { name: string }) => t.name)).toEqual(TOOLS.map((t) => t.name))
  })

  it('masks every client secret and requires no field, so either environment can be left out', () => {
    const fields = manifest.user_config as Record<string, UserConfigField>
    for (const [key, field] of Object.entries(fields)) {
      expect(field.sensitive ?? false, key).toBe(key.endsWith('client_secret'))
      expect(field.required ?? false, key).toBe(false)
    }
  })

  it('maps user_config onto the env contract the server reads', () => {
    const both = parseConfig(
      hostEnv({
        environment: 'prod',
        sandbox_client_id: 'a',
        sandbox_client_secret: 'b',
        sandbox_shop_code: 'SB',
        prod_client_id: 'c',
        prod_client_secret: 'd',
        prod_shop_code: 'PR',
        orders_per_14d: '40',
      }),
    )
    expect(both).toEqual({
      defaultEnv: 'prod',
      credentials: {
        sandbox: { clientId: 'a', clientSecret: 'b', shopCode: 'SB' },
        prod: { clientId: 'c', clientSecret: 'd', shopCode: 'PR' },
      },
      ordersPer14Days: 40,
    })
  })

  it('works with only the sandbox filled in, unset fields staying as placeholders', () => {
    const env = hostEnv({ sandbox_client_id: 'a', sandbox_client_secret: 'b', sandbox_shop_code: 'SB' })
    expect(env.STEVE_PROD_CLIENT_SECRET).toBe('${user_config.prod_client_secret}')
    expect(parseConfig(env)).toEqual({
      defaultEnv: 'sandbox',
      credentials: { sandbox: { clientId: 'a', clientSecret: 'b', shopCode: 'SB' } },
    })
  })
})
