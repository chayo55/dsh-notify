import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import {
  electronEnvironment,
  electronRuntimeHint,
  resolveElectronRuntime,
  selectShell,
} from '../lib/shells.js'

test('selects a shell per platform', () => {
  assert.equal(selectShell('darwin', {}), 'swift')
  assert.equal(selectShell('win32', {}), 'electron')
  assert.equal(selectShell('linux', {}), 'electron')
  assert.equal(selectShell('freebsd', {}), 'unsupported')
})

test('honours explicit overrides, including disable', () => {
  assert.equal(selectShell('darwin', { DSH_NOTIFY_SHELL: 'electron' }), 'electron')
  assert.equal(selectShell('win32', { DSH_NOTIFY_SHELL: 'swift' }), 'swift')
  assert.equal(selectShell('linux', { DSH_NOTIFY_SHELL: 'NONE' }), 'unsupported')
})

test('strips ELECTRON_RUN_AS_NODE case-insensitively', () => {
  const env = electronEnvironment({
    Path: '/usr/bin',
    ELECTRON_RUN_AS_NODE: '1',
    Electron_Run_As_Node: '1',
    electron_enable_logging: '1',
    ELECTRON_FORCE_IS_PACKAGED: '1',
    DSH_NOTIFY_SHELL: 'electron',
  })
  assert.deepEqual(env, { Path: '/usr/bin', DSH_NOTIFY_SHELL: 'electron' })
})

test('reports a missing Electron runtime instead of throwing', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'dsh-notify-shell-'))
  try {
    const result = resolveElectronRuntime(path.join(directory, 'probe.js'))
    assert.ok(result.error instanceof Error)
    assert.match(electronRuntimeHint('win32', result.error), /dsh-notify-electron/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
