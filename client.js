/**
 * dsh-notify page half.
 *
 * Mirrors pending interactions (ask-user questions, approvals, plan reviews)
 * and turn completions into the platform panel, and submits the user's choice
 * through the same public objects the in-app UI uses.
 */

window.__ModuleLoader__.load({
  id: '@chayo55/dsh-notify',
  factory() {
    const BASE = '/dsh-notify'
    const DEBOUNCE_MS = 1500
    const RECONNECT_MS = 2000
    const SUPERSEDED_RECONNECT_MS = 20000

    function fmt(ms) {
      const total = Math.max(0, Math.round(Number(ms) || 0) / 1000)
      if (total < 60) return `${Math.max(1, Math.round(total))}s`
      const minutes = Math.floor(total / 60)
      const seconds = Math.round(total % 60)
      return `${minutes}m ${seconds < 10 ? '0' : ''}${seconds}s`
    }

    return {
      inject: ['sessions', 'workspaces', 'uiSession', 'uiWorkspace'],
      apply(ctx) {
        const isDesktop = Boolean(globalThis.__DSH_TRANSPORT__ && globalThis.__DSH_TRANSPORT__.ownsHost)

        const queue = []
        const seen = new Set()
        const dismissed = new Map()
        const pendingSince = new Map()
        const debounce = new Map()

        let current = null
        let served = 0
        let stopped = false
        let superseded = false
        let reader = null
        let reconnectTimer = null

        async function post(frame) {
          try {
            const response = await fetch(`${BASE}/control`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(frame),
              cache: 'no-store',
            })
            return response.ok
          } catch {
            return false
          }
        }

        function log(message) {
          void post({ t: 'log', msg: String(message).slice(0, 400) })
        }

        function currentSessionId() {
          try {
            const raw = localStorage.getItem('dsh.sessions.current')
            if (!raw) return undefined
            const value = JSON.parse(raw)
            return value && typeof value.sessionId === 'string' ? value.sessionId : undefined
          } catch {
            return undefined
          }
        }

        function pageActive() {
          return document.visibilityState === 'visible' && document.hasFocus()
        }

        function sessionVisible(sessionId) {
          return pageActive() && currentSessionId() === sessionId
        }

        function sessionMeta(sessionId) {
          let title = ''
          let cwd = ''
          let workspace = ''
          try {
            const summary = ctx.sessions.list.getSnapshot().byId[sessionId]
            if (summary) {
              cwd = summary.cwd || ''
              const base = cwd ? cwd.split(/[\\/]/).pop() : ''
              title = summary.displayTitle || summary.title || base || sessionId
            }
          } catch {
            // keep defaults
          }
          try {
            const items = ctx.workspaces.list.getSnapshot().items || []
            const found = items.find((item) => Array.isArray(item.sessionIds) && item.sessionIds.includes(sessionId))
            if (found) {
              workspace = found.title || (found.path ? found.path.split(/[\\/]/).pop() : '')
            }
          } catch {
            // keep defaults
          }
          return { title: title || sessionId, workspace }
        }

        function isSubagent(sessionId) {
          try {
            const summary = ctx.sessions.list.getSnapshot().byId[sessionId]
            return Boolean(summary && (summary.origin === 'subagent' || summary.parentId))
          } catch {
            return false
          }
        }

        function pendingOf(sessionId, key) {
          try {
            const status = ctx.uiSession.sessionStatus.getSnapshot().get(sessionId)
            const pending = status && status.pendingInteraction
            return pending && pending.key === key ? pending : undefined
          } catch {
            return undefined
          }
        }

        function planText(pending) {
          try {
            const question = pending.questions && pending.questions[0]
            return question && typeof question.detail === 'string' ? question.detail : ''
          } catch {
            return ''
          }
        }

        function approvalReason(pending) {
          if (typeof pending.reason === 'string' && pending.reason) return pending.reason
          const display = pending.displayReason
          if (display && typeof display === 'object') {
            return display.en || Object.values(display).find((value) => typeof value === 'string') || ''
          }
          return ''
        }

        function itemFromPending(sessionId, pending, since) {
          const meta = sessionMeta(sessionId)
          const base = {
            id: pending.key,
            sessionId,
            title: meta.title,
            workspace: meta.workspace,
            elapsed: fmt(Date.now() - since),
            index: 0,
            total: 0,
          }
          if (pending.kind === 'approval') {
            return {
              ...base,
              kind: 'approval',
              toolName: pending.toolName || 'tool',
              reason: approvalReason(pending),
            }
          }
          if (pending.kind === 'plan-review') {
            return {
              ...base,
              kind: 'plan-review',
              summary: planText(pending).slice(0, 700),
            }
          }
          return { ...base, kind: 'question', questions: pending.questions }
        }

        function enqueue(item, interactive) {
          if (!item || !item.id) return
          if (seen.has(item.id) || dismissed.has(item.id)) return
          if (isSubagent(item.sessionId)) return
          if (sessionVisible(item.sessionId)) return
          seen.add(item.id)
          if (interactive) {
            const index = queue.findIndex((entry) => entry.kind === 'completed' || entry.kind === 'failed')
            if (index >= 0) queue.splice(index, 0, item)
            else queue.push(item)
          } else {
            queue.push(item)
          }
          pump()
        }

        function pump() {
          if (current || stopped) return
          if (queue.length === 0) {
            void post({ t: 'hide' })
            return
          }
          current = queue.shift()
          served += 1
          current.index = served
          current.total = served + queue.length
          void post({ t: 'show', item: current })
        }

        function endCurrent() {
          current = null
          if (queue.length > 0) {
            pump()
          } else {
            served = 0
            void post({ t: 'hide' })
          }
        }

        function scanPending() {
          let snapshot
          try {
            snapshot = ctx.uiSession.sessionStatus.getSnapshot()
          } catch {
            return
          }
          snapshot.forEach((status, sessionId) => {
            const pending = status && status.pendingInteraction
            if (!pending || !pending.key) return
            if (isSubagent(sessionId)) return
            const key = pending.key
            if (!pendingSince.has(key)) pendingSince.set(key, Date.now())
            if (seen.has(key) || dismissed.has(key)) return
            if (sessionVisible(sessionId)) return
            enqueue(itemFromPending(sessionId, pending, pendingSince.get(key)), true)
          })
        }

        function summaryFor(frame) {
          if (frame.reason === 'completed') return frame.summary || '任务已完成。'
          if (frame.reason === 'error') return frame.error || '执行失败。'
          if (frame.reason === 'max-tokens') return '达到输出上限，任务未完成。'
          if (frame.reason === 'blocked') return '执行被阻止。'
          if (frame.reason === 'aborted') return '任务被中断。'
          return '任务已结束。'
        }

        function handleTurnEnd(frame) {
          const sessionId = frame.sessionId
          if (!sessionId || isSubagent(sessionId)) return
          if (sessionVisible(sessionId)) return

          const previous = debounce.get(sessionId)
          if (previous) clearTimeout(previous)

          const meta = sessionMeta(sessionId)
          const kind = frame.reason === 'completed' ? 'completed' : 'failed'
          const item = {
            id: `turn:${sessionId}:${frame.at || Date.now()}`,
            sessionId,
            kind,
            title: meta.title,
            workspace: meta.workspace,
            elapsed: fmt(frame.elapsedMs),
            summary: summaryFor(frame),
            index: 0,
            total: 0,
          }

          const timer = setTimeout(() => {
            debounce.delete(sessionId)
            if (stopped || sessionVisible(sessionId)) return
            const queued = queue.find((entry) => entry.sessionId === sessionId
              && (entry.kind === 'completed' || entry.kind === 'failed'))
            if (queued) {
              queued.summary = item.summary
              queued.elapsed = item.elapsed
              queued.title = item.title
              queued.workspace = item.workspace
              return
            }
            const showing = current && current.sessionId === sessionId
              && (current.kind === 'completed' || current.kind === 'failed')
            if (showing) return
            enqueue(item, false)
          }, DEBOUNCE_MS)
          debounce.set(sessionId, timer)
        }

        async function handleAction(frame) {
          const item = current
          if (!item || frame.id !== item.id) return
          try {
            if (frame.t === 'answer') {
              const pending = pendingOf(item.sessionId, item.id)
              if (pending && typeof pending.answer === 'function') await pending.answer(frame.answers)
            } else if (frame.t === 'approval') {
              const pending = pendingOf(item.sessionId, item.id)
              if (pending && typeof pending.answer === 'function') await pending.answer(frame.decision)
            } else if (frame.t === 'jump') {
              try {
                ctx.uiWorkspace.openSession(item.sessionId)
              } catch (error) {
                log(`openSession failed: ${error && error.message ? error.message : error}`)
              }
              await post({ t: 'activate' })
            } else if (frame.t === 'close') {
              dismissed.set(item.id, { sessionId: item.sessionId, armed: false, reminded: false })
            }
          } catch (error) {
            await post({ t: 'log', msg: `action failed: ${error && error.message ? error.message : error}` })
          }
          endCurrent()
        }

        function tick() {
          if (stopped) return
          scanPending()

          dismissed.forEach((entry, key) => {
            const pending = pendingOf(entry.sessionId, key)
            if (!pending) {
              dismissed.delete(key)
              return
            }
            if (sessionVisible(entry.sessionId)) {
              entry.armed = true
              return
            }
            if (!entry.armed || entry.reminded) return
            entry.reminded = true
            dismissed.delete(key)
            seen.delete(key)
            enqueue(itemFromPending(entry.sessionId, pending, pendingSince.get(key) || Date.now()), true)
          })

          if (current) {
            const interactive = current.kind === 'question' || current.kind === 'approval'
              || current.kind === 'plan-review'
            // The user switched to the task this card belongs to: stop covering it.
            if (sessionVisible(current.sessionId)) {
              if (interactive) {
                dismissed.set(current.id, {
                  sessionId: current.sessionId,
                  armed: true,
                  reminded: false,
                })
              }
              endCurrent()
            } else if (interactive && !pendingOf(current.sessionId, current.id)) {
              endCurrent()
            }
          }
        }

        function handleFrame(line) {
          let frame
          try {
            frame = JSON.parse(line)
          } catch {
            return
          }
          if (!frame || typeof frame !== 'object') return
          if (frame.t === 'hello') {
            if (current) void post({ t: 'show', item: current })
            else scanPending()
            return
          }
          if (frame.t === 'turn-end') {
            handleTurnEnd(frame)
            return
          }
          if (frame.t === 'superseded') {
            superseded = true
            return
          }
          if (frame.t === 'ping') return
          if (frame.t === 'answer' || frame.t === 'approval' || frame.t === 'close'
            || frame.t === 'jump' || frame.t === 'timeout') {
            void handleAction(frame)
          }
        }

        function scheduleReconnect(delay) {
          if (stopped || reconnectTimer) return
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null
            void connect()
          }, delay)
        }

        async function connect() {
          if (stopped) return
          try {
            const response = await fetch(`${BASE}/events?desktop=${isDesktop ? '1' : '0'}`, {
              cache: 'no-store',
              headers: { accept: 'application/x-ndjson' },
            })
            if (response.status === 409) {
              scheduleReconnect(SUPERSEDED_RECONNECT_MS)
              return
            }
            if (!response.ok || !response.body) throw new Error(`status ${response.status}`)
            superseded = false
            const stream = response.body.getReader()
            reader = stream
            const decoder = new TextDecoder()
            let buffer = ''
            for (;;) {
              const { value, done } = await stream.read()
              if (done) break
              buffer += decoder.decode(value, { stream: true })
              let index
              while ((index = buffer.indexOf('\n')) >= 0) {
                const line = buffer.slice(0, index).trim()
                buffer = buffer.slice(index + 1)
                if (line) handleFrame(line)
              }
            }
            throw new Error('stream closed')
          } catch (error) {
            if (stopped) return
            const message = String(error && error.message ? error.message : error)
            if (!superseded && message !== 'canceled' && message !== 'Cancelled') {
              log(`stream ended: ${message}`)
            }
            scheduleReconnect(superseded ? SUPERSEDED_RECONNECT_MS : RECONNECT_MS)
          }
        }

        ctx.effect(() => {
          const onFocusChange = () => tick()
          window.addEventListener('focus', onFocusChange)
          window.addEventListener('blur', onFocusChange)
          document.addEventListener('visibilitychange', onFocusChange)
          const interval = setInterval(tick, 1000)
          void connect()
          tick()

          return () => {
            stopped = true
            clearInterval(interval)
            window.removeEventListener('focus', onFocusChange)
            window.removeEventListener('blur', onFocusChange)
            document.removeEventListener('visibilitychange', onFocusChange)
            if (reconnectTimer) clearTimeout(reconnectTimer)
            debounce.forEach((timer) => clearTimeout(timer))
            if (reader) {
              try {
                void reader.cancel()
              } catch {
                // already gone
              }
            }
            void post({ t: 'hide' })
          }
        })
      },
    }
  },
})
