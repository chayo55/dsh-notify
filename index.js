/**
 * dsh-notify host half.
 *
 * Owns the native panel helper process and a tiny authenticated HTTP bridge:
 *   GET  /dsh-notify/events   long-lived NDJSON stream (host -> page)
 *   POST /dsh-notify/control  page -> helper frames / app activation
 *
 * The page plugin owns all product logic (visibility, queue, answers). This
 * half only turns durable session facts into turn-end frames and moves frames.
 */

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import {
  electronEnvironment,
  electronRuntimeHint,
  resolveElectronRuntime,
  selectShell,
} from './lib/shells.js'

export const inject = ['webServer', 'connection']

const EVENTS_PATH = '/dsh-notify/events'
const CONTROL_PATH = '/dsh-notify/control'
const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url))
const NATIVE_SWIFT = path.join(PACKAGE_DIR, 'native', 'main.swift')
const NATIVE_HTML = path.join(PACKAGE_DIR, 'native', 'panel.html')
const PREBUILT_SWIFT = path.join(PACKAGE_DIR, 'native', 'bin', 'DSHPanel')
const SHELL_MAIN = path.join(PACKAGE_DIR, 'native', 'shell', 'main.cjs')
const CACHE_DIR = path.join(homedir(), '.dsh', 'cache', 'dsh-notify')
const PLATFORM = process.platform
const SHELL = selectShell()
const IDLE_EXIT_MS = Math.max(0, Number(process.env.DSH_NOTIFY_IDLE_EXIT_MS) || 15 * 60 * 1000)

function log(...args) {
  console.error('[dsh-notify]', ...args)
}

function textOfAssistant(message) {
  const blocks = message && Array.isArray(message.content) ? message.content : []
  const parts = []
  for (const block of blocks) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

export function apply(ctx) {
  const state = {
    disposed: false,
    client: null,
    helper: null,
    helperReady: false,
    helperStartedAt: 0,
    restarts: 0,
    restartTimer: null,
    starting: false,
    startFailed: false,
    idleAt: 0,
    binary: undefined,
    queue: [],
    turns: new Map(),
  }

  // ---------- helper process ----------

  function makeExecutable(file) {
    try {
      chmodSync(file, 0o755)
    } catch {
      // best effort; spawn will report a useful error if this matters
    }
  }

  function binaryPath() {
    if (state.binary !== undefined) return state.binary
    if (existsSync(PREBUILT_SWIFT)) {
      state.binary = PREBUILT_SWIFT
      return state.binary
    }
    const source = readFileSync(NATIVE_SWIFT)
    const hash = createHash('sha256').update(source).digest('hex').slice(0, 16)
    state.binary = path.join(CACHE_DIR, 'bin', `DSHPanel-${hash}`)
    return state.binary
  }

  async function ensureHelper() {
    if (state.disposed || state.helper || state.starting || state.startFailed) return
    if (SHELL === 'unsupported') {
      state.startFailed = true
      log(String(process.env.DSH_NOTIFY_SHELL || '').trim().toLowerCase() === 'none'
        ? 'panel shell disabled by DSH_NOTIFY_SHELL=none'
        : `no panel shell for ${PLATFORM}; supported platforms are macOS, Windows, and Linux`)
      return
    }
    state.starting = true
    try {
      if (SHELL === 'swift') {
        const bin = await buildBinary()
        if (state.disposed || state.helper) return
        spawnSwift(bin)
      } else {
        spawnElectron()
      }
    } catch (error) {
      state.startFailed = true
      log('panel shell unavailable:', error && error.message ? error.message : error)
    } finally {
      state.starting = false
    }
  }

  async function buildBinary() {
    const bin = binaryPath()
    if (existsSync(bin)) {
      makeExecutable(bin)
      return bin
    }
    mkdirSync(path.dirname(bin), { recursive: true })
    const moduleCache = path.join(CACHE_DIR, 'modulecache')
    mkdirSync(moduleCache, { recursive: true })
    const target = process.arch === 'arm64' ? 'arm64-apple-macos11.0' : 'x86_64-apple-macos11.0'
    log('compiling the native helper (first run)')
    await new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/xcrun', [
        'swiftc', '-swift-version', '5', '-O',
        '-target', target,
        '-module-cache-path', moduleCache,
        '-o', bin,
        NATIVE_SWIFT,
        '-framework', 'AppKit', '-framework', 'WebKit',
      ], { stdio: ['ignore', 'ignore', 'pipe'] })
      let stderr = ''
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + String(chunk)).slice(-8000)
      })
      child.on('error', reject)
      child.on('exit', (code) => {
        if (code === 0) resolve()
        else reject(new Error(`swiftc exited ${String(code)}: ${stderr.slice(-2000)}`))
      })
    })
    makeExecutable(bin)
    return bin
  }

  function spawnSwift(bin) {
    if (state.disposed) return
    makeExecutable(bin)
    const child = spawn(bin, ['--html', NATIVE_HTML], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    })
    attachHelper(child, 'swift')
  }

  function spawnElectron() {
    if (state.disposed) return
    const runtime = resolveElectronRuntime()
    if (runtime.error) throw new Error(electronRuntimeHint(PLATFORM, runtime.error))
    const args = [SHELL_MAIN, '--html', NATIVE_HTML, '--idle-exit', String(IDLE_EXIT_MS)]
    // Chromium's setuid sandbox is frequently unavailable for npm-installed
    // Electron on Linux (AppArmor user-namespace restrictions). The panel only
    // loads a local file with contextIsolation and no node integration.
    if (PLATFORM === 'linux') args.push('--no-sandbox')
    const child = spawn(runtime.binary, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: electronEnvironment(process.env),
    })
    attachHelper(child, 'electron')
  }

  function attachHelper(child, kind) {
    state.helper = child
    state.helperReady = false
    state.helperStartedAt = Date.now()
    state.idleAt = 0
    log(`${kind} panel shell started`, child.pid)

    child.stderr.on('data', (chunk) => {
      const text = String(chunk).trim()
      if (text) log('shell:', text)
    })

    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let frame
      try {
        frame = JSON.parse(trimmed)
      } catch {
        log('unparsable shell line:', trimmed.slice(0, 200))
        return
      }
      if (!frame || typeof frame !== 'object') return
      if (frame.t === 'ready') {
        state.helperReady = true
        state.restarts = 0
        flushQueue()
        return
      }
      if (frame.t === 'idle') {
        state.idleAt = Date.now()
        return
      }
      if (frame.t === 'fatal') {
        state.startFailed = true
        log('panel shell reported a fatal error:', String(frame.reason || 'unknown'))
        return
      }
      if (frame.t === 'answer' || frame.t === 'approval' || frame.t === 'close'
        || frame.t === 'jump' || frame.t === 'timeout') {
        sendClient(frame)
        return
      }
      log('unknown shell frame:', frame.t)
    })

    child.on('error', (error) => {
      if (state.helper === child) {
        state.helper = null
        state.helperReady = false
      }
      state.startFailed = true
      log('panel shell process error:', error && error.message ? error.message : error)
    })

    child.on('exit', (code, signal) => {
      if (state.helper === child) {
        state.helper = null
        state.helperReady = false
      }
      if (state.disposed) return
      const idleExit = state.idleAt > 0 && Date.now() - state.idleAt < 15000
      state.idleAt = 0
      if (idleExit) {
        log('panel shell idle-exited; it will start again on the next notification')
        return
      }
      if (state.startFailed) {
        log(`panel shell stopped (code=${String(code)} signal=${String(signal)})`)
        return
      }
      const lived = Date.now() - state.helperStartedAt
      if (lived > 30000) state.restarts = 0
      log(`panel shell exited (code=${String(code)} signal=${String(signal)}); restarting`)
      scheduleRestart()
    })
  }

  function scheduleRestart() {
    if (state.disposed || state.restartTimer) return
    state.restarts += 1
    const delay = Math.min(2000 * state.restarts, 30000)
    state.restartTimer = setTimeout(() => {
      state.restartTimer = null
      if (state.disposed) return
      if (state.startFailed) return
      void ensureHelper()
    }, delay)
  }

  function sendHelper(frame) {
    if (state.helper && state.helperReady) {
      try {
        state.helper.stdin.write(`${JSON.stringify(frame)}\n`)
        return
      } catch (error) {
        log('shell stdin failed:', error && error.message ? error.message : error)
      }
    }
    if (state.queue.length >= 20) state.queue.shift()
    state.queue.push(frame)
    // The Electron shell exits when idle. Any pending frame is the signal to
    // warm it up again instead of waiting for the next reconnect.
    if (!state.helper && !state.startFailed) void ensureHelper()
  }

  function flushQueue() {
    if (!state.helper || !state.helperReady) return
    while (state.queue.length > 0) {
      const frame = state.queue.shift()
      try {
        state.helper.stdin.write(`${JSON.stringify(frame)}\n`)
      } catch {
        state.queue.unshift(frame)
        return
      }
    }
  }

  // ---------- page bridge ----------

  function guard(req, res) {
    let rejection
    try {
      rejection = ctx.connection.requestRejection(req)
    } catch {
      rejection = 403
    }
    if (rejection === undefined) return true
    res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(rejection === 401 ? 'unauthorized' : 'forbidden')
    return false
  }

  function sendClient(frame) {
    const client = state.client
    if (!client) return
    client.send(frame)
  }

  function onEvents(req, res) {
    if (!guard(req, res)) return
    let desktop = false
    try {
      desktop = new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('desktop') === '1'
    } catch {
      desktop = false
    }

    if (state.client && state.client.desktop && !desktop) {
      res.writeHead(409, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('the desktop window owns the panel')
      return
    }

    const previous = state.client
    if (previous) {
      previous.send({ t: 'superseded' })
      previous.close()
      state.client = null
    }

    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    res.flushHeaders?.()

    const client = {
      desktop,
      res,
      closed: false,
      send(frame) {
        if (client.closed) return
        try {
          res.write(`${JSON.stringify(frame)}\n`)
        } catch {
          client.closed = true
        }
      },
      close() {
        client.closed = true
        try {
          res.end()
        } catch {
          // already gone
        }
      },
    }
    state.client = client

    const heartbeat = setInterval(() => client.send({ t: 'ping' }), 15000)
    res.on('close', () => {
      clearInterval(heartbeat)
      if (state.client === client) {
        state.client = null
        sendHelper({ t: 'hide' })
      }
    })

    client.send({ t: 'hello', at: Date.now() })
    // A fresh page owns the view; drop any stale card from a previous session.
    sendHelper({ t: 'hide' })
    void ensureHelper()
  }

  function readBody(req, res, callback) {
    let body = ''
    let done = false
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > 262144) {
        done = true
        req.destroy()
        res.writeHead(413)
        res.end()
      }
    })
    req.on('end', () => {
      if (!done) callback(body)
    })
  }

  function onControl(req, res) {
    if (!guard(req, res)) return
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' })
      res.end()
      return
    }
    readBody(req, res, (body) => {
      let frame
      try {
        frame = JSON.parse(body)
      } catch {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('bad json')
        return
      }
      if (frame && frame.t === 'show' && frame.item) {
        sendHelper({ t: 'show', item: frame.item })
      } else if (frame && frame.t === 'hide') {
        sendHelper({ t: 'hide' })
      } else if (frame && frame.t === 'activate') {
        activateDesktop()
      } else if (frame && frame.t === 'log') {
        log('client:', String(frame.msg || ''))
      }
      res.writeHead(204)
      res.end()
    })
  }

  function activateDesktop() {
    if (PLATFORM === 'darwin') {
      const child = spawn('/usr/bin/open', ['-b', 'com.deepseek.dsh'], { stdio: 'ignore' })
      child.on('error', () => {
        const fallback = spawn('/usr/bin/open', ['-a', 'DeepSeek Harness'], { stdio: 'ignore' })
        fallback.on('error', (error) => log('activate failed:', error && error.message ? error.message : error))
      })
      return
    }
    if (PLATFORM === 'win32') {
      focusWindowsWindow()
      return
    }
    focusLinuxWindow()
  }

  /**
   * Ask Windows to foreground the existing DSH window. AppActivate matches the
   * process name or a title prefix, so it works whether the window title is
   * "DeepSeek Harness" or carries the current session name.
   */
  function focusWindowsWindow() {
    const script = "if (-not (New-Object -ComObject WScript.Shell).AppActivate('DeepSeek Harness')) { exit 1 }"
    let settled = false
    const relaunch = () => {
      if (settled) return
      settled = true
      relaunchDesktop()
    }
    try {
      const child = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script,
      ], { stdio: 'ignore', windowsHide: true })
      child.on('error', relaunch)
      child.on('exit', (code) => {
        if (code !== 0) relaunch()
      })
    } catch {
      relaunchDesktop()
    }
  }

  function focusLinuxWindow() {
    const attempts = [
      ['wmctrl', ['-a', 'DeepSeek Harness']],
      ['xdotool', ['search', '--name', 'DeepSeek Harness', 'windowactivate', '--sync']],
    ]
    let index = 0
    const next = () => {
      if (index >= attempts.length) {
        relaunchDesktop()
        return
      }
      const [command, args] = attempts[index]
      index += 1
      try {
        const child = spawn(command, args, { stdio: 'ignore' })
        child.on('error', next)
        child.on('exit', (code) => {
          if (code !== 0) next()
        })
      } catch {
        next()
      }
    }
    next()
  }

  /**
   * Last resort for Windows/Linux: launching the desktop binary a second time
   * triggers DSH's single-instance handler, which focuses the running window.
   * The Electron runtime is only present when DSH itself is the desktop app.
   */
  function relaunchDesktop() {
    if (!process.versions.electron) {
      log('cannot activate DSH: not running inside the desktop app')
      return
    }
    try {
      const child = spawn(process.execPath, [], {
        detached: true,
        stdio: 'ignore',
        env: electronEnvironment(process.env),
      })
      child.on('error', (error) => log('activate failed:', error && error.message ? error.message : error))
      child.unref()
      log('asked DSH to foreground itself')
    } catch (error) {
      log('activate failed:', error && error.message ? error.message : error)
    }
  }

  // ---------- durable facts ----------

  function onSessionEvent(session, event) {
    if (state.disposed || !session || !event) return
    const header = session.header
    if (header && header.origin === 'subagent') return
    const sessionId = session.id
    if (!sessionId) return

    if (event.type === 'turn/start') {
      state.turns.set(sessionId, { startedAt: event.time, text: '' })
      return
    }

    if (event.type === 'assistant/message') {
      const text = textOfAssistant(event.data && event.data.message)
      if (!text) return
      const record = state.turns.get(sessionId) || { startedAt: event.time, text: '' }
      record.text = text
      state.turns.set(sessionId, record)
      return
    }

    if (event.type !== 'turn/end') return

    const record = state.turns.get(sessionId)
    state.turns.delete(sessionId)
    const reason = (event.data && event.data.reason) || { kind: 'completed' }
    if (reason.kind === 'interrupted' || reason.kind === 'forked') return
    if (reason.kind === 'aborted' && reason.reason && reason.reason.kind === 'user') return

    sendClient({
      t: 'turn-end',
      sessionId,
      reason: reason.kind,
      error: reason.kind === 'error'
        ? String((reason.error && reason.error.message) || '')
        : '',
      summary: record ? record.text : '',
      elapsedMs: record ? Math.max(0, event.time - record.startedAt) : 0,
      at: event.time,
    })
  }

  // ---------- lifecycle ----------

  ctx.on('session/event', onSessionEvent)

  ctx.effect(() => {
    const offEvents = ctx.webServer.register({ kind: 'exact', path: EVENTS_PATH, handler: onEvents })
    const offControl = ctx.webServer.register({ kind: 'exact', path: CONTROL_PATH, handler: onControl })
    void ensureHelper()
    return () => {
      state.disposed = true
      offEvents()
      offControl()
      if (state.restartTimer) clearTimeout(state.restartTimer)
      if (state.client) {
        state.client.send({ t: 'superseded' })
        state.client.close()
        state.client = null
      }
      if (state.helper) {
        try {
          state.helper.stdin.end()
        } catch {
          // already closed
        }
        state.helper.kill('SIGTERM')
        state.helper = null
      }
    }
  })
}
