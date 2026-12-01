/**
 * Repository checks that do not require a DSH installation.
 *
 * Run with: node scripts/check.mjs
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const problems = []

function fail(message) {
  problems.push(message)
}

function readJson(relative) {
  const file = path.join(root, relative)
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    fail(`${relative}: ${error.message}`)
    return null
  }
}

function walk(directory) {
  const out = []
  for (const name of readdirSync(directory)) {
    if (name === 'node_modules' || name === 'build' || name === '.git') continue
    const file = path.join(directory, name)
    const stat = statSync(file)
    if (stat.isDirectory()) out.push(...walk(file))
    else out.push(file)
  }
  return out
}

const packageJson = readJson('package.json')
const patch = readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8')
const client = readFileSync(path.join(root, 'client.js'), 'utf8')

if (!packageJson) {
  console.error(problems.join('\n'))
  process.exit(1)
}

if (packageJson.name !== '@chayo55/dsh-notify') fail('package name must be @chayo55/dsh-notify')
if (packageJson.version !== '0.1.0') fail('package version must be 0.1.0')
if (!patch.includes(`'${packageJson.name}'`)) fail('cordis.patch.yml must reference the package name')
if (!client.includes(`id: '${packageJson.name}'`)) fail('client.js loader id must match the package name')
for (const platform of ['darwin', 'win32', 'linux']) {
  if (!packageJson.dsh?.bundle?.platforms?.includes(platform)) fail(`dsh.bundle.platforms is missing ${platform}`)
}
if (!packageJson.files?.includes('native')) fail('package.json files must include native/')
const runtime = readJson('runtime/package.json')
if (runtime) {
  if (runtime.version !== packageJson.version) fail('runtime/package.json version must match the plugin')
  if (!runtime.os?.includes('win32') || !runtime.os?.includes('linux')) fail('runtime must target win32 and linux')
  if (runtime.dependencies?.electron !== '44.11.6') {
    fail('runtime electron version is unexpected')
  }
}

const helper = path.join(root, 'native', 'bin', 'DSHPanel')
if (process.platform === 'darwin') {
  if (!existsSync(helper)) fail('native/bin/DSHPanel is missing; run npm run build:helper')
  else {
    const header = readFileSync(helper).subarray(0, 4)
    if (!(header[0] === 0xca && header[1] === 0xfe && header[2] === 0xba && header[3] === 0xbe)) {
      fail('native/bin/DSHPanel is not a universal Mach-O binary')
    }
    const executable = statSync(helper).mode & 0o111
    if (!executable) fail('native/bin/DSHPanel is not executable')
  }
}

const syntaxFiles = walk(root).filter((file) => /\.(?:m?js|cjs)$/.test(file))
for (const file of syntaxFiles) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'pipe' })
  if (result.status !== 0) {
    fail(`${path.relative(root, file)}: ${String(result.stderr).trim().split('\n')[0]}`)
  }
}

for (const file of walk(root).filter((name) => name.endsWith('.json'))) {
  try {
    JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    fail(`${path.relative(root, file)}: ${error.message}`)
  }
}

for (const doc of ['README.md', 'LICENSE', 'docs/DETAIL.md', 'docs/PROTOCOL.md', 'docs/PLATFORM-DESIGN.md', 'docs/INSTALL.md']) {
  if (!existsSync(path.join(root, doc))) fail(`missing ${doc}`)
}

if (problems.length > 0) {
  console.error(`check failed:\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
console.log(`check ok (${syntaxFiles.length} scripts)`)
