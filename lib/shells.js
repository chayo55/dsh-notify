/**
 * Platform shell selection and runtime discovery.
 *
 * dsh-notify renders one HTML panel through two interchangeable shells:
 *
 *   darwin            native Swift helper (NSPanel + WKWebView + vibrancy)
 *   win32 / linux     Electron helper (frameless transparent BrowserWindow)
 *
 * The Electron binary is optional and installed only on Windows and Linux by
 * @chayo55/dsh-notify-electron, whose package.json carries `"os": ["win32",
 * "linux"]`. macOS installs never download it.
 */

import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'

export const ELECTRON_RUNTIME_PACKAGE = '@chayo55/dsh-notify-electron'

/** @typedef {'swift' | 'electron' | 'unsupported'} ShellKind */

/**
 * Pick the shell for a platform. DSH_NOTIFY_SHELL exists so the Electron shell
 * can be exercised on macOS during development.
 *
 * @param {NodeJS.Platform} [platform]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {ShellKind}
 */
export function selectShell(platform = process.platform, env = process.env) {
  const override = String(env.DSH_NOTIFY_SHELL || '').trim().toLowerCase()
  if (override === 'swift' || override === 'electron') return override
  if (override === 'none') return 'unsupported'
  if (platform === 'darwin') return 'swift'
  if (platform === 'win32' || platform === 'linux') return 'electron'
  return 'unsupported'
}

/**
 * Child-process environment for Electron. DSH's host runs with
 * ELECTRON_RUN_AS_NODE=1; inheriting it would make the shell start as Node and
 * exit immediately. On Windows environment names are case-insensitive, so the
 * filter is case-insensitive too.
 *
 * @param {NodeJS.ProcessEnv} [base]
 * @returns {NodeJS.ProcessEnv}
 */
export function electronEnvironment(base = process.env) {
  /** @type {NodeJS.ProcessEnv} */
  const env = {}
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue
    const lower = key.toLowerCase()
    if (
      lower === 'electron_run_as_node'
      || lower === 'electron_force_is_packaged'
      || lower === 'electron_no_asar'
      || lower === 'electron_enable_logging'
    ) continue
    env[key] = value
  }
  return env
}

/**
 * Resolve the Electron executable installed by the optional runtime package.
 *
 * @param {string | URL} [resolveFrom]
 * @returns {{ binary: string, manifest: string } | { error: Error }}
 */
export function resolveElectronRuntime(resolveFrom = import.meta.url) {
  try {
    const requireFrom = createRequire(resolveFrom)
    const manifest = requireFrom.resolve(`${ELECTRON_RUNTIME_PACKAGE}/package.json`)
    const requireRuntime = createRequire(manifest)
    const binary = requireRuntime('electron')
    if (typeof binary !== 'string' || binary.length === 0) {
      throw new Error('the electron package did not return an executable path')
    }
    if (!existsSync(binary)) {
      throw new Error(`Electron executable is missing at ${binary}`)
    }
    return { binary, manifest }
  } catch (error) {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }
}

/**
 * Human-readable remedy for a missing Electron runtime.
 *
 * @param {string} platform
 * @param {unknown} error
 */
export function electronRuntimeHint(platform, error) {
  const detail = error instanceof Error ? error.message : String(error)
  const mirror = platform === 'win32'
    ? 'set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ and reinstall'
    : 'set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ and reinstall'
  return [
    `no Electron runtime for the ${platform} panel shell (${detail}).`,
    `Install the optional package: npm i ${ELECTRON_RUNTIME_PACKAGE}@0.1.0`,
    `If the Electron download was blocked, ${mirror}.`,
  ].join(' ')
}
