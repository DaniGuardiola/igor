// The Computer page's terminal: xterm.js in the browser ↔ a same-origin WebSocket ↔ `docker exec -i`
// into the computer running `script` (so a real pty exists inside) attached to one shared tmux session.
// No pty on the Mac (no native module): the pty is made inside the container, its size is set there
// with `stty`. Every socket is its own tmux client of the session "owner", so a reload or another
// device re-attaches to the same shell; closing the socket stops only that client (igor-run --kill),
// never the tmux server or what runs in it. Agents can read it: `tmux capture-pane -t owner -p`.
import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import type { TerminalClientMessage, TerminalServerMessage } from '@shared/types'
import { logger } from '../log'
import { IGOR_RUN } from './docker'

const log = logger('terminal')

/** the tmux session every terminal attaches to (agents read it with `tmux capture-pane -t owner -p`) */
export const TMUX_SESSION = 'owner'
/** OSC sequence the attach script prints first: the pty's path, so resizes can `stty -F` it */
const TTY_MARK_START = '\x1b]6973;'
const TTY_MARK_END = '\x07'
/**
 * What it prints last with `once`. script itself doesn't end with its shell while its stdin is open, and loses
 * what the shell said just before: igor ends it all when it reads this.
 */
export const END_MARK = `${TTY_MARK_START}end${TTY_MARK_END}`
const MAX_TERMINALS = 6
/** input this recent counts as "the owner is using the terminal" (holds off container updates) */
const IN_USE_MS = 10 * 60_000
/** output waiting for a slow client above this pauses the computer's side (tmux then slows down) … */
const PAUSE_ABOVE = 1024 * 1024
/** … and it flows again once the socket is down to this */
const RESUME_BELOW = 256 * 1024
/** sockets that don't answer a ping within this are dropped (a phone gone off the network) */
const HEARTBEAT_MS = 45_000

export const clampSize = (cols: unknown, rows: unknown) => ({
  cols: Math.max(10, Math.min(500, Math.floor(Number(cols)) || 100)),
  rows: Math.max(4, Math.min(200, Math.floor(Number(rows)) || 30)),
})

/**
 * The command run in the computer for one terminal: igor-run (its own process group, so closing it is
 * sure) → script (a pty) → the shell prints the pty path as an OSC mark, sets the size, makes the
 * session if needed (no status bar, mouse on so scrolling reaches tmux's scrollback) and attaches.
 * `exit` ends the session: the loop makes a new one, so there's always a shell. script's stdin never
 * ends (`cat`, then `sleep`): an EOF would be typed into the pane as ^D and end the owner's shell. It
 * isn't a pipeline, which would wait for that `sleep` when tmux fails. igor-run --kill stops it all.
 * `once` (the `igor` command): `exit`, or detaching from tmux, leaves.
 */
export function terminalArgv(session: string, cols: number, rows: number, once = false): string[] {
  const { cols: c, rows: r } = clampSize(cols, rows)
  const s = TMUX_SESSION
  const inner =
    `printf '\\033]6973;%s\\007' "$(tty)"; stty cols ${c} rows ${r} 2>/dev/null; ` +
    `n=0; while { tmux has-session -t ${s} 2>/dev/null || tmux -u new-session -d -s ${s} -c /config \\; set-option -t ${s} status off \\; set-option -t ${s} mouse on >/dev/null 2>&1; } ` +
    `&& [ $n -lt 3 ]; do if tmux -u attach-session -t ${s}; then ${once ? `printf '\\033]6973;end\\007'; sleep 10; exit 0` : 'n=0; clear'}; else n=$((n + 1)); fi; sleep 0.2; done`
  return [IGOR_RUN, session, 'bash', '-c', 'exec script -qfec "$1" /dev/null < <(exec 2>/dev/null; cat; exec sleep infinity)', 'igor-terminal', inner]
}

/** The `stty` that resizes a terminal's pty (tmux follows: the kernel sends it SIGWINCH). */
export function resizeArgv(tty: string, cols: number, rows: number): string[] | null {
  if (!/^\/dev\/pts\/\d{1,5}$/.test(tty)) return null
  const { cols: c, rows: r } = clampSize(cols, rows)
  return ['stty', '-F', tty, 'cols', String(c), 'rows', String(r)]
}

/**
 * Finds the tty mark at the start of the output. Returns the pty path once seen (and the output after
 * it), or `pending` while the mark may still be arriving. Output without a mark passes through.
 */
export function takeTtyMark(buf: string): { tty: string | null; rest: string; pending: boolean } {
  const i = buf.indexOf(TTY_MARK_START)
  if (i < 0) {
    // a prefix of the mark may be at the very end: wait for more (bounded by the caller)
    for (let k = Math.min(TTY_MARK_START.length - 1, buf.length); k > 0; k--) if (TTY_MARK_START.startsWith(buf.slice(-k))) return { tty: null, rest: buf, pending: true }
    return { tty: null, rest: buf, pending: false }
  }
  const j = buf.indexOf(TTY_MARK_END, i)
  if (j < 0) return { tty: null, rest: buf, pending: buf.length - i < 64 }
  return { tty: buf.slice(i + TTY_MARK_START.length, j), rest: buf.slice(0, i) + buf.slice(j + 1), pending: false }
}

export function parseClientMessage(raw: string): TerminalClientMessage | null {
  try {
    const m = JSON.parse(raw)
    if (m?.type === 'input' && typeof m.data === 'string' && m.data.length <= 64_000) return { type: 'input', data: m.data }
    if (m?.type === 'resize') return { type: 'resize', ...clampSize(m.cols, m.rows) }
    if (m?.type === 'ping') return { type: 'ping' }
  } catch {}
  return null
}

export interface TerminalDeps {
  /** a long-lived process in the computer with piped stdio (docker.ts spawnExec) */
  spawn(argv: string[], o: { cwd?: string; env?: Record<string, string> }): ChildProcess
  /** a short command in the computer (the resize) */
  exec(argv: string[]): Promise<{ code: number | null }>
  /** igor-run --kill <session> */
  kill(session: string): Promise<unknown>
  /** the computer is running (started if needed) */
  ensureUp(): Promise<void>
}

interface Term {
  id: string
  ws: WebSocket
  child: ChildProcess | null
  tty: string | null
  /** the latest size asked for, and whether a resize is being applied */
  size: { cols: number; rows: number }
  once: boolean
  resizing: boolean
  resizeAgain: boolean
  closed: boolean
  /** answered the last ws ping */
  alive: boolean
}

export function createTerminals(deps: TerminalDeps) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 })
  const terms = new Set<Term>()
  let lastInput = 0
  const heartbeat = setInterval(() => {
    for (const t of terms) {
      if (!t.alive) {
        close(t, 'no answer to ping')
        t.ws.terminate()
        continue
      }
      t.alive = false
      try {
        t.ws.ping()
      } catch {}
    }
  }, HEARTBEAT_MS)
  heartbeat.unref?.()

  const send = (t: Term, m: TerminalServerMessage) => {
    if (t.ws.readyState === t.ws.OPEN) t.ws.send(JSON.stringify(m))
  }

  async function applyResize(t: Term) {
    if (!t.tty || t.closed) return
    if (t.resizing) {
      t.resizeAgain = true
      return
    }
    t.resizing = true
    try {
      do {
        t.resizeAgain = false
        const argv = resizeArgv(t.tty, t.size.cols, t.size.rows)
        if (argv) await deps.exec(argv).catch(() => {})
      } while (t.resizeAgain && !t.closed)
    } finally {
      t.resizing = false
    }
  }

  /** stops this terminal's tmux client (the session stays) and the docker client */
  function close(t: Term, why: string) {
    if (t.closed) return
    t.closed = true
    terms.delete(t)
    log.debug(`terminal ${t.id} closed (${why})`)
    void deps.kill(t.id).catch(() => {})
    const c = t.child
    if (c && c.exitCode == null && c.pid != null) {
      try {
        process.kill(-c.pid, 'SIGTERM')
      } catch {
        try {
          c.kill('SIGTERM')
        } catch {}
      }
    }
    if (t.ws.readyState === t.ws.OPEN || t.ws.readyState === t.ws.CONNECTING) t.ws.close(1000, why.slice(0, 100))
  }

  async function start(t: Term) {
    let child: ChildProcess
    try {
      await deps.ensureUp()
      if (t.closed) return
      child = deps.spawn(terminalArgv(t.id, t.size.cols, t.size.rows, t.once), {
        cwd: '/config',
        env: { TERM: 'xterm-256color', COLORTERM: 'truecolor' },
      })
    } catch (e) {
      send(t, { type: 'error', message: e instanceof Error ? e.message : String(e) })
      close(t, 'computer not running')
      return
    }
    t.child = child
    let head = ''
    let marked = false
    let err = ''
    // backpressure: ws keeps unsent frames in memory, so a slow client (a phone on cellular, a
    // tunnel) pauses the docker client's stdout; the pipe then fills and tmux holds its output
    const resumeWhenDrained = () => {
      if (t.closed || !child.stdout?.isPaused()) return
      if (t.ws.bufferedAmount <= RESUME_BELOW) child.stdout.resume()
      else setTimeout(resumeWhenDrained, 50)
    }
    const forward = (s: string) => {
      if (!s || t.ws.readyState !== t.ws.OPEN) return
      t.ws.send(Buffer.from(s, 'utf8'), { binary: true })
      if (t.ws.bufferedAmount > PAUSE_ABOVE && child.stdout && !child.stdout.isPaused()) {
        child.stdout.pause()
        setTimeout(resumeWhenDrained, 50)
      }
    }
    child.stdout?.setEncoding('utf8')
    let last = ''
    child.stdout?.on('data', (d: string) => {
      if (t.closed) return
      last = t.once ? (last + d).slice(-END_MARK.length) : ''
      if (last === END_MARK) {
        if (d.endsWith(END_MARK)) forward(d.slice(0, -END_MARK.length))
        send(t, { type: 'exit', code: 0, reason: null })
        return close(t, 'left')
      }
      if (marked) return forward(d)
      head += d
      const m = takeTtyMark(head)
      if (m.pending && head.length < 4096) return
      marked = true
      head = ''
      if (m.tty) {
        t.tty = m.tty
        send(t, { type: 'ready', session: TMUX_SESSION })
        void applyResize(t)
      }
      forward(m.rest)
    })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (d: string) => {
      if (err.length < 4000) err += d
    })
    child.stdin?.on('error', () => {})
    child.on('error', (e) => {
      send(t, { type: 'error', message: e.message })
      close(t, 'spawn failed')
    })
    child.once('exit', (code) => {
      if (t.closed) return
      const reason = err.trim().split('\n').pop()?.slice(0, 300) || null
      send(t, { type: 'exit', code, reason })
      close(t, `exited ${code}`)
    })
  }

  function onConnection(ws: WebSocket, req: IncomingMessage) {
    const url = new URL(req.url ?? '/', 'http://x')
    const t: Term = {
      id: `term-${randomBytes(4).toString('hex')}`,
      ws,
      child: null,
      tty: null,
      size: clampSize(url.searchParams.get('cols'), url.searchParams.get('rows')),
      once: url.searchParams.get('once') === '1',
      resizing: false,
      resizeAgain: false,
      closed: false,
      alive: true,
    }
    if (terms.size >= MAX_TERMINALS) {
      ws.send(JSON.stringify({ type: 'error', message: 'Too many terminals are open. Close one and try again.' } satisfies TerminalServerMessage))
      ws.close(1013, 'too many terminals')
      return
    }
    terms.add(t)
    ws.on('pong', () => {
      t.alive = true
    })
    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (t.closed) return
      t.alive = true
      const text = isBinary ? null : data.toString()
      const m = text ? parseClientMessage(text) : null
      if (!m) return
      if (m.type === 'input') {
        lastInput = Date.now()
        t.child?.stdin?.write(m.data)
      } else if (m.type === 'resize') {
        t.size = { cols: m.cols, rows: m.rows }
        void applyResize(t)
      } else send(t, { type: 'pong' })
    })
    ws.on('close', () => close(t, 'socket closed'))
    ws.on('error', () => close(t, 'socket error'))
    void start(t)
  }

  return {
    /** take over an upgrade the HTTP server already authorized */
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
      wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, req))
    },
    /** open terminals */
    count: () => terms.size,
    /** someone typed in a terminal recently (holds off container updates) */
    inUse: () => terms.size > 0 && Date.now() - lastInput < IN_USE_MS,
    stop() {
      clearInterval(heartbeat)
      for (const t of Array.from(terms)) close(t, 'igor stopping')
      wss.close()
    },
  }
}

export type Terminals = ReturnType<typeof createTerminals>
