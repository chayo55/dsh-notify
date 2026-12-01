'use strict'

/**
 * Preload bridge for the Electron panel shell.
 *
 * panel.html talks to its native host through
 * `window.webkit.messageHandlers.bridge.postMessage(frame)`, the WKWebView API
 * used by the macOS helper. Reproducing that shape here means the page needs
 * zero platform branches.
 */

const { contextBridge, ipcRenderer } = require('electron')

function post(message) {
  if (!message || typeof message !== 'object') return
  try {
    // Only cloneable JSON values cross the boundary.
    ipcRenderer.send('dsh-notify:page', JSON.parse(JSON.stringify(message)))
  } catch {
    // ignore malformed page frames
  }
}

contextBridge.exposeInMainWorld('webkit', {
  messageHandlers: {
    bridge: { postMessage: post },
  },
})

// A neutral alias for future shells that do not emulate WebKit.
contextBridge.exposeInMainWorld('dshNotify', { post })

window.addEventListener('DOMContentLoaded', () => {
  document.documentElement.classList.add('shell-electron')
  document.documentElement.classList.add(`shell-${process.platform}`)
})
