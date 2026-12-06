import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import WebSocket from 'ws'
import { END_MARK, clampSize, createTerminals, parseClientMessage, resizeArgv, takeTtyMark, terminalArgv } from './terminal'

test('the attach command: igor-run → script (a pty) → tmux session "owner", sized first', () => {
  const argv = terminalArgv('term-1a2b', 120, 40)
  assert.deepEqual(argv.slice(0, 4), ['/opt/igor/runtime/igor-run', 'term-1a2b', 'bash', '-c'])
  // stdin to script never ends (an EOF would type ^D into the owner's shell)
  assert.equal(argv[4], 'exec script -qfec "$1" /dev/null < <(exec 2>/dev/null; cat; exec sleep infinity)')
  assert.match(argv[6], /^printf '\\033\]6973;%s\\007' "\$\(tty\)"; stty cols 120 rows 40/)
  assert.match(argv[6], /tmux has-session -t owner 2>\/dev\/null \|\| tmux -u new-session -d -s owner/)
  // `exit` ends the session: the loop makes a new one
  assert.match(argv[6], /while \{ .* \} && .*; do if tmux -u attach-session -t owner; .*; done$/)
  assert.deepEqual(clampSize(9999, -3), { cols: 500, rows: 4 })
  assert.deepEqual(clampSize('x', undefined), { cols: 100, rows: 30 })
  assert.deepEqual(resizeArgv('/dev/pts/3', 80, 24), ['stty', '-F', '/dev/pts/3', 'cols', '80', 'rows', '24'])
  assert.equal(resizeArgv('/etc/passwd', 80, 24), null)
})

test('the tty mark is taken out of the output, even when split across chunks', () => {
  assert.deepEqual(takeTtyMark('\x1b]6973;/dev/pts/4\x07hello'), { tty: '/dev/pts/4', rest: 'hello', pending: false })
  assert.equal(takeTtyMark('\x1b]69').pending, true)
  assert.equal(takeTtyMark('\x1b]6973;/dev/pt').pending, true)
  assert.deepEqual(takeTtyMark('plain output'), { tty: null, rest: 'plain output', pending: false })
})

test('client messages are checked', () => {
  assert.deepEqual(parseClientMessage('{"type":"input","data":"ls\\r"}'), { type: 'input', data: 'ls\r' })
  assert.deepEqual(parseClientMessage('{"type":"resize","cols":90,"rows":20}'), { type: 'resize', cols: 90, rows: 20 })
  assert.equal(parseClientMessage('{"type":"exec","cmd":"rm"}'), null)
  assert.equal(parseClientMessage('nope'), null)
})

/** a fake `docker exec` child: stdin/stdout pipes, exit on demand */
function fakeChild() {
  const child = new EventEmitter() as ChildProcess & { input: string[] }
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  child.input = []
  stdin.on('data', (d) => child.input.push(d.toString()))
  Object.assign(child, { stdin, stdout, stderr, pid: undefined, exitCode: null, kill: () => true })
  return child
}

async function withServer(terms: ReturnType<typeof createTerminals>, fn: (url: string) => Promise<void>) {
  const server = http.createServer()
  server.on('upgrade', (req, socket, head) => terms.handleUpgrade(req, socket, head))
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  try {
    await fn(`ws://127.0.0.1:${port}/api/computer/terminal?cols=100&rows=30`)
  } finally {
    terms.stop()
    server.close()
  }
}

const until = async (cond: () => boolean, ms = 2000) => {
  const end = Date.now() + ms
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
  assert.ok(cond(), 'timed out')
}

test('a socket attaches, streams both ways, resizes the pty, and closing it stops only its client', async () => {
  const spawned: { argv: string[]; child: ReturnType<typeof fakeChild> }[] = []
  const execs: string[][] = []
  const killed: string[] = []
  const terms = createTerminals({
    spawn: (argv) => {
      const child = fakeChild()
      spawned.push({ argv, child })
      return child
    },
    exec: async (argv) => {
      execs.push(argv)
      return { code: 0 }
    },
    kill: async (s) => void killed.push(s),
    ensureUp: async () => {},
  })
  await withServer(terms, async (url) => {
    const ws = new WebSocket(url)
    const text: any[] = []
    const bytes: string[] = []
    ws.on('message', (d, binary) => (binary ? bytes.push(d.toString()) : text.push(JSON.parse(d.toString()))))
    await new Promise((r) => ws.once('open', r))
    await until(() => spawned.length === 1)
    const { argv, child } = spawned[0]
    const session = argv[1]
    assert.match(session, /^term-[0-9a-f]{8}$/)
    ;(child.stdout as PassThrough).write('\x1b]6973;/dev/pts/7\x07')
    ;(child.stdout as PassThrough).write('$ ')
    await until(() => text.some((m) => m.type === 'ready') && bytes.join('') === '$ ')
    // the mark never reaches the browser
    assert.ok(!bytes.join('').includes('6973'))
    // the first size is applied to the pty once it is known
    await until(() => execs.length >= 1)
    assert.deepEqual(execs[0], ['stty', '-F', '/dev/pts/7', 'cols', '100', 'rows', '30'])

    ws.send(JSON.stringify({ type: 'input', data: 'ls\r' }))
    ws.send(JSON.stringify({ type: 'resize', cols: 80, rows: 24 }))
    ws.send(JSON.stringify({ type: 'ping' }))
    await until(() => child.input.join('') === 'ls\r' && text.some((m) => m.type === 'pong'))
    await until(() => execs.some((e) => e[4] === '80'))
    assert.equal(terms.count(), 1)
    assert.equal(terms.inUse(), true)

    ws.close()
    await until(() => killed.includes(session))
    assert.equal(terms.count(), 0)
  })
})

test('the process ending tells the browser and closes the socket', async () => {
  let child: ReturnType<typeof fakeChild> | null = null
  const terms = createTerminals({
    spawn: () => (child = fakeChild()),
    exec: async () => ({ code: 0 }),
    kill: async () => {},
    ensureUp: async () => {},
  })
  await withServer(terms, async (url) => {
    const ws = new WebSocket(url)
    const text: any[] = []
    ws.on('message', (d, binary) => !binary && text.push(JSON.parse(d.toString())))
    const closed = new Promise((r) => ws.once('close', r))
    await until(() => !!child)
    ;(child!.stderr as PassThrough).write('tmux: server exited\n')
    await new Promise((r) => setTimeout(r, 20))
    child!.emit('exit', 1, null)
    await closed
    assert.deepEqual(
      text.find((m) => m.type === 'exit'),
      { type: 'exit', code: 1, reason: 'tmux: server exited' },
    )
  })
})

test('?once=1: leaving the shell ends the connection, though the process goes on', async () => {
  let child: ReturnType<typeof fakeChild> | null = null
  const killed: string[] = []
  const terms = createTerminals({
    spawn: (argv) => {
      assert.match(argv.at(-1)!, /attach-session -t owner; then printf .*end.*exit 0; else/)
      return (child = fakeChild())
    },
    exec: async () => ({ code: 0 }),
    kill: async (s) => void killed.push(s),
    ensureUp: async () => {},
  })
  await withServer(terms, async (url) => {
    const ws = new WebSocket(`${url}${url.includes('?') ? '&' : '?'}once=1`)
    const text: any[] = []
    let bytes = ''
    ws.on('message', (d, binary) => (binary ? (bytes += d) : text.push(JSON.parse(d.toString()))))
    const closed = new Promise<number>((r) => ws.once('close', r))
    await until(() => !!child)
    const out = child!.stdout as PassThrough
    out.write('\x1b]6973;/dev/pts/7\x07$ exit\r\n[exited]')
    // the mark may come in pieces
    out.write(END_MARK.slice(0, 5))
    await until(() => bytes.includes('[exited]'))
    out.write(END_MARK.slice(5))
    assert.equal(await closed, 1000)
    assert.deepEqual(
      text.find((m) => m.type === 'exit'),
      { type: 'exit', code: 0, reason: null },
    )
    assert.equal(killed.length, 1)
  })
})

test('a stopped computer is an error message, not a hang', async () => {
  const terms = createTerminals({
    spawn: () => {
      throw new Error('should not spawn')
    },
    exec: async () => ({ code: 0 }),
    kill: async () => {},
    ensureUp: async () => {
      throw new Error("The computer isn't running.")
    },
  })
  await withServer(terms, async (url) => {
    const ws = new WebSocket(url)
    const text: any[] = []
    ws.on('message', (d) => text.push(JSON.parse(d.toString())))
    await new Promise((r) => ws.once('close', r))
    assert.deepEqual(text[0], { type: 'error', message: "The computer isn't running." })
  })
})

test('a slow client pauses the output instead of piling it up in igor', async () => {
  const spawned: ReturnType<typeof fakeChild>[] = []
  const terms = createTerminals({
    spawn: () => {
      const child = fakeChild()
      spawned.push(child)
      return child
    },
    exec: async () => ({ code: 0 }),
    kill: async () => {},
    ensureUp: async () => {},
  })
  await withServer(terms, async (url) => {
    const ws = new WebSocket(url)
    let received = 0
    ws.on('message', (d, binary) => {
      if (binary) received += (d as Buffer).length
    })
    await new Promise((r) => ws.once('open', r))
    await until(() => spawned.length === 1)
    const out = spawned[0].stdout as PassThrough
    out.write('\x1b]6973;/dev/pts/7\x07')
    ws.pause() // the client stops reading (a phone on a slow network)
    const chunk = 'y\n'.repeat(32 * 1024)
    let written = 0
    // like `yes`: keep writing while the pipe takes it
    for (let i = 0; i < 2000 && written < 64 * 1024 * 1024; i++) {
      if (out.isPaused() && out.writableNeedDrain) break
      out.write(chunk)
      written += chunk.length
      await new Promise((r) => setImmediate(r))
    }
    await until(() => out.isPaused(), 5000)
    assert.ok(written < 64 * 1024 * 1024, 'the writer was held back')
    ws.resume()
    await until(() => received >= written, 10_000)
    await until(() => !out.isPaused(), 5000)
    ws.close()
  })
})
