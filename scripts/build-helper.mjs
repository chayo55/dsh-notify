/**
 * Build the universal macOS panel helper.
 *
 * Produces native/bin/DSHPanel as a fat arm64 + x86_64 binary and ad-hoc signs
 * it. npm publishes this prebuilt file so end users do not need Xcode Command
 * Line Tools; the host plugin only falls back to compiling main.swift when the
 * file is missing (for example in a git checkout).
 *
 * Usage: node scripts/build-helper.mjs
 * Requires: macOS with Xcode Command Line Tools.
 */

import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = path.join(root, 'native', 'main.swift')
const output = path.join(root, 'native', 'bin', 'DSHPanel')
const build = path.join(root, 'build')
const moduleCache = path.join(build, 'modulecache')
const targets = [
  { arch: 'arm64', target: 'arm64-apple-macos11.0', file: path.join(build, 'DSHPanel-arm64') },
  { arch: 'x86_64', target: 'x86_64-apple-macos11.0', file: path.join(build, 'DSHPanel-x86_64') },
]

function fail(message) {
  console.error(`build-helper: ${message}`)
  process.exit(1)
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error) fail(`${command}: ${result.error.message}`)
  if (result.status !== 0) fail(`${command} exited with ${String(result.status)}`)
}

if (process.platform !== 'darwin') {
  fail('the macOS helper can only be built on macOS')
}
if (!existsSync(source)) fail(`missing source: ${source}`)

mkdirSync(path.dirname(output), { recursive: true })
mkdirSync(moduleCache, { recursive: true })

for (const entry of targets) {
  console.log(`compiling ${entry.arch}…`)
  run('/usr/bin/xcrun', [
    'swiftc',
    '-swift-version', '5',
    '-O',
    '-target', entry.target,
    '-module-cache-path', moduleCache,
    '-o', entry.file,
    source,
    '-framework', 'AppKit',
    '-framework', 'WebKit',
  ])
}

console.log('creating universal binary…')
run('/usr/bin/lipo', ['-create', '-output', output, ...targets.map((entry) => entry.file)])
chmodSync(output, 0o755)

console.log('ad-hoc signing…')
run('/usr/bin/codesign', ['--force', '--sign', '-', output])

run('/usr/bin/lipo', ['-info', output])
run('/usr/bin/codesign', ['--verify', '--verbose', output])
console.log(`built ${output}`)
