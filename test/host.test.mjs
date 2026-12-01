import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DSH_NOTIFY_SHELL = 'none'

const { apply } = await import('../index.js')

function framesOf(chunks) {
  return chunks
    .join('')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function sseClient() {
  const chunks = []
  let closeHandler = null
  const res = {
    writeHead() {},
    flushHeaders() {},
    write(chunk) {
      chunks.push(chunk)
      return true
    },
    end() {},
    on(event, handler) {
      if (event === 'close') closeHandler = handler
    },
  }
  return {
    req: { url: '/dsh-notify/events?desktop=1', headers: {} },
    res,
    chunks,
    close() {
      if (closeHandler) closeHandler()
    },
  }
}

function harness() {
  const routes = new Map()
  const disposers = []
  let sessionHandler = null
  const ctx = {
    webServer: {
      register({ path, handler }) {
        routes.set(path, handler)
        return () => routes.delete(path)
      },
    },
    connection: { requestRejection: () => undefined },
    on(event, handler) {
      if (event === 'session/event') sessionHandler = handler
    },
    effect(callback) {
      disposers.push(callback())
    },
  }
  apply(ctx)
  return {
    routes,
    emitSession(session, event) {
      sessionHandler(session, event)
    },
    dispose() {
      for (const dispose of disposers) dispose()
    },
  }
}

test('streams a completion fact to the desktop client', () => {
  const host = harness()
  const client = sseClient()
  host.routes.get('/dsh-notify/events')(client.req, client.res)
  const hello = framesOf(client.chunks)
  assert.equal(hello[0].t, 'hello')

  const now = Date.now()
  const session = { id: 'session-1', header: { origin: 'main' } }
  host.emitSession(session, { type: 'turn/start', time: now - 4200 })
  host.emitSession(session, {
    type: 'assistant/message',
    time: now - 1000,
    data: { message: { content: [{ type: 'text', text: 'all checks passed' }] } },
  })
  host.emitSession(session, {
    type: 'turn/end',
    time: now,
    data: { reason: { kind: 'completed' } },
  })

  const frames = framesOf(client.chunks)
  const end = frames.find((frame) => frame.t === 'turn-end')
  assert.ok(end, 'turn-end frame was forwarded')
  assert.equal(end.sessionId, 'session-1')
  assert.equal(end.reason, 'completed')
  assert.equal(end.summary, 'all checks passed')
  assert.ok(end.elapsedMs >= 4000)

  client.close()
  host.dispose()
})

test('ignores subagent turns and user aborts', () => {
  const host = harness()
  const client = sseClient()
  host.routes.get('/dsh-notify/events')(client.req, client.res)

  host.emitSession({ id: 'sub', header: { origin: 'subagent' } }, {
    type: 'turn/end',
    time: Date.now(),
    data: { reason: { kind: 'completed' } },
  })
  host.emitSession({ id: 'session-2', header: { origin: 'main' } }, {
    type: 'turn/end',
    time: Date.now(),
    data: { reason: { kind: 'aborted', reason: { kind: 'user' } } },
  })

  assert.equal(framesOf(client.chunks).filter((frame) => frame.t === 'turn-end').length, 0)
  client.close()
  host.dispose()
})

test('accepts control frames and answers with 204', () => {
  const host = harness()
  let status = 0
  const body = JSON.stringify({ t: 'show', item: { kind: 'completed', id: 'x' } })
  const req = {
    method: 'POST',
    url: '/dsh-notify/control',
    headers: {},
    setEncoding() {},
    on(event, handler) {
      if (event === 'data') handler(body)
      if (event === 'end') handler()
    },
  }
  const res = {
    writeHead(code) {
      status = code
    },
    end() {},
  }
  host.routes.get('/dsh-notify/control')(req, res)
  assert.equal(status, 204)
  host.dispose()
})
