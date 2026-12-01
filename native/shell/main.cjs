'use strict'

/**
 * dsh-notify panel shell for Windows and Linux.
 *
 * Electron is used as a portable, no-compile window host: the same panel.html
 * that the macOS Swift helper renders is loaded here in a frameless,
 * transparent, always-on-top BrowserWindow. The process speaks the exact same
 * NDJSON protocol on stdin/stdout as the Swift helper, so the host plugin and
 * the page plugin are platform agnostic.
 *
 * Protocol (one JSON object per line):
 *   in   {t:"show", item}  {t:"hide"}  {t:"quit"}  {t:"demo"}
 *   out  {t:"ready"}  {t:"answer"|"approval"|"close"|"jump"|"timeout", ...}
 *        {t:"idle"}   (about to exit to release memory; host restarts on demand)
 */

const { app, BrowserWindow, ipcMain, screen } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const readline = require('node:readline')

const PANEL_WIDTH = 520
const TOP_GAP = 8
const MAX_HEIGHT_RATIO = 0.72
const DEFAULT_IDLE_EXIT_MS = 15 * 60 * 1000

function log(...args) {
  console.error('[panel-shell]', ...args)
}

function write(frame) {
  try {
    process.stdout.write(`${JSON.stringify(frame)}\n`)
  } catch {
    // host is gone; stdin close will end the process
  }
}

function parseArguments(argv) {
  const options = {
    html: path.join(__dirname, '..', 'panel.html'),
    demo: false,
    duration: 0,
    item: null,
    page: 0,
    idleExitMs: DEFAULT_IDLE_EXIT_MS,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--html' && argv[index + 1]) {
      options.html = argv[index + 1]
      index += 1
    } else if (arg === '--demo') {
      options.demo = true
    } else if (arg === '--duration' && argv[index + 1]) {
      options.duration = Math.max(0, Number(argv[index + 1]) || 0)
      index += 1
    } else if (arg === '--item' && argv[index + 1]) {
      options.item = Number(argv[index + 1]) || 0
      options.demo = true
      index += 1
    } else if (arg === '--page' && argv[index + 1]) {
      options.page = Math.max(0, Number(argv[index + 1]) || 0)
      index += 1
    } else if (arg === '--idle-exit' && argv[index + 1]) {
      options.idleExitMs = Math.max(0, Number(argv[index + 1]) || 0)
      index += 1
    }
  }
  return options
}

const options = parseArguments(process.argv.slice(2))

// Keep Chromium's profile out of the user's home root and make it disposable.
try {
  const cache = path.join(os.homedir(), '.dsh', 'cache', 'dsh-notify', 'electron')
  fs.mkdirSync(cache, { recursive: true })
  app.setPath('userData', cache)
} catch (error) {
  log('userData override failed:', error && error.message ? error.message : error)
}

app.setName('DSH Notify')
if (process.platform === 'win32') app.setAppUserModelId('com.chayo55.dsh-notify')
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
// Native window occlusion can throttle a top-most window that appears to be
// covered on Windows; the panel must keep painting and running its timers.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

/** @type {BrowserWindow | null} */
let win = null
let ready = false
let shown = false
let pendingShow = false
let contentHeight = 220
let hideTimer = null
let idleTimer = null
let demoQuitTimer = null
/** @type {string[]} */
const deferred = []

function currentDisplay() {
  try {
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  } catch {
    return screen.getPrimaryDisplay()
  }
}

function targetBounds(height) {
  const display = currentDisplay()
  const area = display.workArea
  const maxHeight = Math.max(160, Math.floor(area.height * MAX_HEIGHT_RATIO))
  return {
    x: Math.round(area.x + (area.width - PANEL_WIDTH) / 2),
    y: Math.round(area.y + TOP_GAP),
    width: PANEL_WIDTH,
    height: Math.min(Math.max(Math.ceil(height), 96), maxHeight),
  }
}

function evaluate(code) {
  if (!win || win.isDestroyed() || !ready) return
  win.webContents.executeJavaScript(code).catch(() => {
    // navigation/deferred frames are not worth surfacing
  })
}

function evaluateFrame(frame) {
  evaluate(`window.panel && window.panel.receive(${JSON.stringify(frame)})`)
}

function flushDeferred() {
  while (deferred.length > 0) {
    const code = deferred.shift()
    evaluate(code)
  }
}

function playChime(kind) {
  const interactive = kind === 'question' || kind === 'approval' || kind === 'plan-review'
  const notes = interactive ? [[880, 0], [1318.5, 0.085]] : [[659.25, 0]]
  const script = `(function () {
    try {
      var C = window.AudioContext || window.webkitAudioContext
      var ctx = new C()
      var now = ctx.currentTime
      var notes = ${JSON.stringify(notes)}
      notes.forEach(function (note) {
        var osc = ctx.createOscillator()
        var gain = ctx.createGain()
        osc.type = 'sine'
        osc.frequency.value = note[0]
        gain.gain.setValueAtTime(0.0001, now + note[1])
        gain.gain.exponentialRampToValueAtTime(0.075, now + note[1] + 0.012)
        gain.gain.exponentialRampToValueAtTime(0.0001, now + note[1] + 0.55)
        osc.connect(gain)
        gain.connect(ctx.destination)
        osc.start(now + note[1])
        osc.stop(now + note[1] + 0.6)
      })
      setTimeout(function () { ctx.close() }, 1400)
    } catch (error) { /* audio is best effort */ }
  })()`
  evaluate(script)
}

function clearIdle() {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
}

function scheduleIdleExit() {
  clearIdle()
  if (!options.idleExitMs || options.demo) return
  idleTimer = setTimeout(() => {
    idleTimer = null
    if (shown) return
    log('idle, releasing the shell process')
    write({ t: 'idle' })
    app.quit()
  }, options.idleExitMs)
}

function showPanel() {
  if (!win || !ready || shown || !pendingShow) return
  if (hideTimer) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
  clearIdle()

  const bounds = targetBounds(contentHeight)
  win.setBounds(bounds, false)
  win.showInactive()
  shown = true
  pendingShow = false

  // Let the first frame paint at translateY(-125%), then slide in.
  win.webContents
    .executeJavaScript(
      "document.documentElement.classList.remove('shell-leave','shell-enter');"
      + 'void document.documentElement.offsetWidth;'
      + "requestAnimationFrame(function () { requestAnimationFrame(function () {"
      + "document.documentElement.classList.add('shell-enter')"
      + '}) })',
    )
    .catch(() => {})

  try {
    win.setAlwaysOnTop(true, 'screen-saver')
  } catch {
    // older Linux window managers ignore levels
  }
}

function resizePanel() {
  if (!win || !shown) return
  const bounds = win.getBounds()
  const next = targetBounds(contentHeight)
  if (Math.abs(bounds.height - next.height) < 1) return
  win.setBounds({ x: bounds.x, y: bounds.y, width: PANEL_WIDTH, height: next.height }, false)
}

function hidePanel() {
  pendingShow = false
  if (!win || win.isDestroyed()) return
  if (!shown) {
    evaluateFrame({ t: 'hide' })
    scheduleIdleExit()
    return
  }
  shown = false
  if (hideTimer) clearTimeout(hideTimer)
  evaluate("document.documentElement.classList.add('shell-leave')")
  hideTimer = setTimeout(() => {
    hideTimer = null
    if (!win || win.isDestroyed()) return
    evaluateFrame({ t: 'hide' })
    win.hide()
    evaluate("document.documentElement.classList.remove('shell-leave','shell-enter')")
    scheduleIdleExit()
  }, 240)
}

function handleShow(item) {
  if (!item || typeof item !== 'object') return
  pendingShow = true
  if (hideTimer) {
    clearTimeout(hideTimer)
    hideTimer = null
    evaluate("document.documentElement.classList.remove('shell-leave')")
  }
  clearIdle()
  playChime(item.kind)
  if (ready) evaluateFrame({ t: 'show', item })
}

function createWindow() {
  win = new BrowserWindow({
    width: PANEL_WIDTH,
    height: 220,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: true,
    roundedCorners: true,
    acceptFirstMouse: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false,
      devTools: Boolean(process.env.DSH_NOTIFY_DEVTOOLS),
    },
  })

  win.setMenuBarVisibility(false)
  try {
    win.setAlwaysOnTop(true, 'screen-saver')
  } catch {
    // ignored on platforms without levels
  }
  try {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  } catch {
    // Windows has no virtual desktops API here
  }
  if (process.platform === 'darwin' && app.dock) app.dock.hide()

  const cssPath = path.join(__dirname, 'panel-shell.css')
  let shellCss = ''
  try {
    shellCss = fs.readFileSync(cssPath, 'utf8')
  } catch (error) {
    log('panel-shell.css unavailable:', error && error.message ? error.message : error)
  }

  win.webContents.on('did-finish-load', async () => {
    if (shellCss) {
      try {
        await win.webContents.insertCSS(shellCss)
      } catch (error) {
        log('style injection failed:', error && error.message ? error.message : error)
      }
    }
    ready = true
    scheduleIdleExit()
    write({ t: 'ready' })
    flushDeferred()
    if (options.demo) {
      setTimeout(() => {
        pendingShow = true
        if (options.item !== null) {
          evaluate(`window.panel && window.panel.showIndex(${options.item}, ${options.page})`)
        } else {
          evaluate('window.panel && window.panel.startDemo()')
        }
      }, 320)
      if (options.duration > 0) {
        demoQuitTimer = setTimeout(() => app.quit(), options.duration)
      }
    }
  })

  win.webContents.on('did-fail-load', (_event, code, description) => {
    log(`load failed (${code}): ${description}`)
  })

  win.webContents.on('render-process-gone', (_event, details) => {
    log('renderer gone:', JSON.stringify(details))
    write({ t: 'fatal', reason: details && details.reason })
    app.quit()
  })

  win.webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape' && options.demo) {
      app.quit()
    }
  })

  win.loadFile(options.html).catch((error) => {
    log('cannot load panel HTML:', error && error.message ? error.message : error)
    write({ t: 'fatal', reason: 'html' })
    app.quit()
  })
}

ipcMain.on('dsh-notify:page', (event, message) => {
  if (!win || event.sender !== win.webContents) return
  if (!message || typeof message !== 'object') return
  const type = message.t
  if (type === 'height') {
    contentHeight = Math.max(1, Math.ceil(Number(message.h) || 220))
    if (pendingShow && !shown) showPanel()
    else if (shown) resizePanel()
    return
  }
  if (type === 'answer' || type === 'approval' || type === 'close' || type === 'jump' || type === 'timeout') {
    write(message)
    return
  }
  if (type === 'quit' && options.demo) {
    app.quit()
    return
  }
  if (type === 'log') log(String(message.msg || '').slice(0, 400))
})

function handleLine(line) {
  const text = line.trim()
  if (!text) return
  let frame
  try {
    frame = JSON.parse(text)
  } catch {
    log('bad stdin line:', text.slice(0, 200))
    return
  }
  if (!frame || typeof frame !== 'object') return
  if (frame.t === 'show') {
    handleShow(frame.item)
  } else if (frame.t === 'hide') {
    hidePanel()
  } else if (frame.t === 'quit') {
    app.quit()
  } else if (frame.t === 'demo' && options.demo) {
    evaluate('window.panel && window.panel.startDemo()')
  }
}

function startStdinReader() {
  const reader = readline.createInterface({ input: process.stdin })
  reader.on('line', handleLine)
  reader.on('close', () => {
    log('stdin closed')
    app.quit()
  })
}

app.whenReady().then(() => {
  if (process.platform === 'darwin' && app.dock) app.dock.hide()
  createWindow()
  startStdinReader()
})

app.on('window-all-closed', () => app.quit())

app.on('before-quit', () => {
  if (demoQuitTimer) clearTimeout(demoQuitTimer)
  clearIdle()
})
