// Proves `npx -y steve-mcp` works from the public registry alone:
// packs the package, installs the tarball into an empty temp project with an
// empty npm user config (no .npmrc, no GitHub token, public registry only),
// then runs the installed bin.
// Usage: pnpm build && node scripts/check-pack.mjs

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const dir = mkdtempSync(join(tmpdir(), 'steve-mcp-pack-'))
// Run npm's own JavaScript CLI through Node, without a shell, so paths with
// spaces stay single arguments on every platform (npm.cmd needs a shell).
const nodeDir = dirname(process.execPath)
const npmCli = [
  join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
].find(existsSync)
const npm = (args, options) =>
  npmCli ? execFileSync(process.execPath, [npmCli, ...args], options) : execFileSync('npm', args, options)

// Only PATH and HOME-like basics; drop every npm and token variable.
const env = {
  PATH: process.env.PATH,
  HOME: dir,
  USERPROFILE: dir,
  npm_config_userconfig: join(dir, 'empty-npmrc'),
  npm_config_registry: 'https://registry.npmjs.org/',
}
writeFileSync(env.npm_config_userconfig, '')

function fail(message) {
  console.error(`check-pack: ${message}`)
  process.exitCode = 1
}

try {
  const packed = JSON.parse(
    npm(['pack', '--json', '--ignore-scripts', '--pack-destination', dir], { cwd: root, env, encoding: 'utf8' }),
  )
  const tarball = join(dir, packed[0].filename)
  const files = packed[0].files.map((f) => f.path).sort()
  console.log(`check-pack: ${packed[0].filename}, ${packed[0].size} bytes packed, files ${files.join(', ')}`)

  const project = join(dir, 'project')
  mkdirSync(project)
  writeFileSync(join(project, 'package.json'), '{"name":"check-pack","private":true}\n')
  npm(['install', '--no-audit', '--no-fund', tarball], { cwd: project, env, stdio: 'inherit' })

  const bin = join(project, 'node_modules', ...pkg.name.split('/'), pkg.bin['steve-mcp'])
  const version = spawnSync(process.execPath, [bin, '--version'], { env, encoding: 'utf8' })
  if (version.status !== 0 || version.stdout.trim() !== pkg.version) fail(`--version gave "${version.stdout.trim()}" (exit ${version.status})`)
  else console.log(`check-pack: --version ${version.stdout.trim()}`)

  const unconfigured = spawnSync(process.execPath, [bin], { env, input: '', encoding: 'utf8' })
  if (unconfigured.status !== 1 || !unconfigured.stderr.startsWith('steve-mcp: No Steve credentials')) {
    fail(`an unconfigured start should exit 1 with a message (exit ${unconfigured.status})`)
  } else console.log('check-pack: unconfigured start exits 1 with a readable message')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
