// The owner's terminal in the computer: xterm.js over a same-origin WebSocket to a tmux session that
// outlives the page (reload, or switch from the phone to the laptop, and you're back where you were).
import { FitAddon } from '@xterm/addon-fit'
import { Terminal as XTerm, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { TerminalClientMessage, TerminalServerMessage } from '@shared/api'
import { Button } from '@web/components/ui/button'
import { Pill } from '@web/components/ui/pill'
import { useIsDark } from '@web/lib/theme'
import { cn } from '@client/format'

// Hex, not oklch: xterm parses colors itself. Close to the app's card and text tokens.
const LIGHT: ITheme = {
  background: '#ffffff',
  foreground: '#2b2a27',
  cursor: '#b5603a',
  cursorAccent: '#ffffff',
  selectionBackground: '#f0d9cc',
  scrollbarSliderBackground: '#d6d4d080',
  scrollbarSliderHoverBackground: '#c4c1bccc',
  scrollbarSliderActiveBackground: '#b4b1a9',
  black: '#2b2a27',
  red: '#c0392b',
  green: '#3b8a55',
  yellow: '#9a6b12',
  blue: '#3a68b5',
  magenta: '#8e4fa8',
  cyan: '#2a8291',
  white: '#8a877f',
  brightBlack: '#6f6c65',
  brightRed: '#d9503f',
  brightGreen: '#4aa368',
  brightYellow: '#b58319',
  brightBlue: '#4f7fd0',
  brightMagenta: '#a564c0',
  brightCyan: '#3a9cad',
  brightWhite: '#b4b1a9',
}
const DARK: ITheme = {
  background: '#1a1917',
  foreground: '#e9e7e2',
  cursor: '#e09a72',
  cursorAccent: '#1a1917',
  selectionBackground: '#4a3b31',
  scrollbarSliderBackground: '#45433f99',
  scrollbarSliderHoverBackground: '#55534ecc',
  scrollbarSliderActiveBackground: '#66635d',
  black: '#3a3935',
  red: '#ef7a6b',
  green: '#7cc48f',
  yellow: '#e3c072',
  blue: '#82a9ea',
  magenta: '#c99ae0',
  cyan: '#7cc6d2',
  white: '#d8d5ce',
  brightBlack: '#77746c',
  brightRed: '#f59a8d',
  brightGreen: '#9ad6aa',
  brightYellow: '#efd191',
  brightBlue: '#a3c1f2',
  brightMagenta: '#dab5ec',
  brightCyan: '#9dd7e0',
  brightWhite: '#f4f2ee',
}

const MONO = "'Geist Mono Variable', 'SF Mono', Menlo, Consolas, monospace"

type Conn = 'connecting' | 'open' | 'reconnecting' | 'resting' | 'full'

/** a page in the background lets go of its terminal after this (tmux keeps the session) … */
const HIDDEN_CLOSE_MS = 3 * 60_000
/** … and so does a Terminal tab nobody looked at for this long */
const INACTIVE_CLOSE_MS = 15 * 60_000
/** the server's close code when too many terminals are open */
const TOO_MANY = 1013

const coarsePointer = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches

function socketUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${proto}//${location.host}/api/computer/terminal`
}

/** `onLeave`: Escape and then Tab, the keyboard's way out, as Tab alone is the terminal's */
export function TerminalPanel({ active, onLeave }: { active: boolean; onLeave: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<XTerm | null>(null)
  const ws = useRef<WebSocket | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const [conn, setConn] = useState<Conn>('connecting')
  const [exited, setExited] = useState<string | null>(null)
  const [ctrl, setCtrl] = useState(false)
  const ctrlRef = useRef(false)
  const sendRef = useRef<(m: TerminalClientMessage) => void>(() => {})
  /** open the socket again (after resting, or "Try again" when the terminals were full) */
  const wakeRef = useRef<() => void>(() => {})
  /** let go of the socket for now */
  const restRef = useRef<(state?: Conn) => void>(() => {})
  const activeRef = useRef(active)
  activeRef.current = active
  const leaveRef = useRef(onLeave)
  leaveRef.current = onLeave
  ctrlRef.current = ctrl
  const dark = useIsDark()
  const [touch] = useState(coarsePointer)

  // one terminal and one socket for the life of the page; reconnects re-attach the same tmux session
  useEffect(() => {
    const el = host.current
    if (!el) return
    const t = new XTerm({
      fontFamily: MONO,
      fontSize: window.matchMedia('(max-width: 640px)').matches ? 12.5 : 13.5,
      lineHeight: 1.15,
      cursorBlink: !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      scrollback: 5000,
      theme: document.documentElement.classList.contains('dark') ? DARK : LIGHT,
      allowProposedApi: false,
    })
    const f = new FitAddon()
    t.loadAddon(f)
    t.open(el)
    term.current = t
    fit.current = f
    t.textarea?.setAttribute('aria-description', 'Escape, then Tab leaves the terminal')
    let escaped = false
    t.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown' || e.key === 'Shift') return true
      if (e.key === 'Tab' && escaped) {
        escaped = false
        e.preventDefault()
        leaveRef.current()
        return false
      }
      escaped = e.key === 'Escape'
      // the app's (⌘K)
      return !e.metaKey || e.key.toLowerCase() !== 'k'
    })
    // xterm measures the cell size once: measure again when the web font has arrived
    void document.fonts?.load(`${t.options.fontSize}px 'Geist Mono Variable'`).then(() => {
      if (term.current !== t) return
      t.options.fontFamily = `${MONO} `
      sendSize()
    })

    let stopped = false
    /** resting: closed on purpose (page hidden, tab unused, too many terminals); no retries */
    let resting = false
    let attempt = 0
    let retry: ReturnType<typeof setTimeout> | undefined

    const send = (m: TerminalClientMessage) => {
      const s = ws.current
      if (s?.readyState === WebSocket.OPEN) s.send(JSON.stringify(m))
    }
    const sendSize = () => {
      try {
        f.fit()
      } catch {
        return
      }
      if (t.cols > 0 && t.rows > 0) send({ type: 'resize', cols: t.cols, rows: t.rows })
    }

    const connect = () => {
      if (stopped || resting) return
      const s = new WebSocket(socketUrl())
      s.binaryType = 'arraybuffer'
      ws.current = s
      s.onopen = () => {
        attempt = 0
        setConn('open')
        setExited(null)
        sendSize()
      }
      s.onmessage = (ev) => {
        if (typeof ev.data !== 'string') {
          t.write(new Uint8Array(ev.data as ArrayBuffer))
          return
        }
        let m: TerminalServerMessage
        try {
          m = JSON.parse(ev.data) as TerminalServerMessage
        } catch {
          return
        }
        if (m.type === 'ready') setExited(null)
        else if (m.type === 'exit') setExited(m.reason ?? 'The terminal closed.')
        else if (m.type === 'error') t.write(`\r\n\x1b[2m${m.message}\x1b[0m\r\n`)
      }
      s.onclose = (ev) => {
        if (ws.current === s) ws.current = null
        if (stopped || resting) return
        if (ev.code === TOO_MANY) {
          // retrying would only knock again: wait for "Try again"
          resting = true
          setConn('full')
          return
        }
        setConn('reconnecting')
        attempt++
        retry = setTimeout(connect, Math.min(10_000, 500 * 2 ** Math.min(attempt, 5)))
      }
    }
    connect()

    restRef.current = (state: Conn = 'resting') => {
      if (resting) return
      resting = true
      clearTimeout(retry)
      ws.current?.close(1000, 'resting')
      ws.current = null
      setConn(state)
    }
    wakeRef.current = () => {
      if (!resting || stopped) return
      resting = false
      attempt = 0
      setConn('connecting')
      connect()
    }
    // a page in the background lets go of its terminal after a while, and takes it back when seen
    let hiddenTimer: ReturnType<typeof setTimeout> | undefined
    const onVisibility = () => {
      clearTimeout(hiddenTimer)
      if (document.hidden) hiddenTimer = setTimeout(() => restRef.current(), HIDDEN_CLOSE_MS)
      else if (resting && activeRef.current) wakeRef.current()
    }
    document.addEventListener('visibilitychange', onVisibility)

    const input = t.onData((data) => {
      let out = data
      if (ctrlRef.current && data.length === 1) {
        const code = data.toUpperCase().charCodeAt(0)
        if (code >= 64 && code <= 95) out = String.fromCharCode(code - 64)
        setCtrl(false)
      }
      send({ type: 'input', data: out })
    })
    const ro = new ResizeObserver(() => sendSize())
    ro.observe(el)
    // keeps idle sockets alive through proxies (Cloudflare closes quiet ones after ~100 s)
    const keepalive = setInterval(() => send({ type: 'ping' }), 30_000)
    sendRef.current = send

    return () => {
      stopped = true
      clearTimeout(retry)
      clearTimeout(hiddenTimer)
      document.removeEventListener('visibilitychange', onVisibility)
      clearInterval(keepalive)
      ro.disconnect()
      input.dispose()
      ws.current?.close()
      ws.current = null
      t.dispose()
      term.current = null
    }
  }, [])

  useEffect(() => {
    if (term.current) term.current.options.theme = dark ? DARK : LIGHT
  }, [dark])

  // hidden tabs have no size: refit and focus when shown. A tab left unused rests its socket.
  useEffect(() => {
    if (!active) {
      const id = setTimeout(() => restRef.current(), INACTIVE_CLOSE_MS)
      return () => clearTimeout(id)
    }
    if (!document.hidden) wakeRef.current()
    const id = requestAnimationFrame(() => {
      try {
        fit.current?.fit()
      } catch {
        // not laid out yet
      }
      // the arrows go on from one tab to the next
      if (!document.activeElement?.matches('[role=tab]:focus-visible')) term.current?.focus()
    })
    return () => cancelAnimationFrame(id)
  }, [active])

  const key = (seq: string) => {
    sendRef.current({ type: 'input', data: seq })
    term.current?.focus()
  }
  const paste = async () => {
    try {
      term.current?.paste(await navigator.clipboard.readText())
      term.current?.focus()
    } catch {
      toast.error('Your browser doesn’t let igor paste here.')
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={cn('relative min-h-0 flex-1 overflow-hidden rounded-2xl border bg-card shadow-soft')}>
        <div ref={host} className="absolute inset-0 px-3 py-2" onClick={() => term.current?.focus()} />
        {conn === 'full' || conn === 'resting' ? (
          <div className="absolute inset-x-3 top-3 flex justify-center">
            <div className="flex items-center gap-3 rounded-xl border bg-card px-3.5 py-2.5 text-[13.5px] shadow-soft">
              <span className="text-muted-foreground">{conn === 'full' ? 'Too many terminals are open on other pages or devices.' : 'Paused while you were away.'}</span>
              <Button size="xs" variant="outline" onClick={() => wakeRef.current()}>
                {conn === 'full' ? 'Try again' : 'Reconnect'}
              </Button>
            </div>
          </div>
        ) : conn !== 'open' || exited ? (
          <div className="pointer-events-none absolute top-2.5 right-3">
            <Pill tone={exited ? 'neutral' : 'brand'} dot pulse={!exited}>
              {exited ? 'Closed' : conn === 'connecting' ? 'Connecting' : 'Reconnecting'}
            </Pill>
          </div>
        ) : null}
      </div>
      {touch ? (
        <KeyRow
          ctrl={ctrl}
          onCtrl={() => {
            setCtrl((c) => !c)
            term.current?.focus()
          }}
          onKey={key}
          onPaste={() => void paste()}
        />
      ) : null}
    </div>
  )
}

/** Keys a phone's keyboard doesn't have. Taps keep focus in the terminal (no keyboard flicker). */
function KeyRow({ ctrl, onCtrl, onKey, onPaste }: { ctrl: boolean; onCtrl: () => void; onKey: (seq: string) => void; onPaste: () => void }) {
  const row = useRef<HTMLDivElement>(null)
  /** there's more that way: it ends softly */
  const [more, setMore] = useState({ left: false, right: false })
  useEffect(() => {
    const el = row.current!
    const look = () => setMore({ left: el.scrollLeft > 1, right: el.scrollLeft < el.scrollWidth - el.clientWidth - 1 })
    const size = new ResizeObserver(look)
    size.observe(el)
    el.addEventListener('scroll', look, { passive: true })
    return () => {
      size.disconnect()
      el.removeEventListener('scroll', look)
    }
  }, [])
  const k = (label: ReactNode, seq: string, aria?: string) => (
    <KeyButton key={seq} aria-label={aria} onPress={() => onKey(seq)}>
      {label}
    </KeyButton>
  )
  return (
    <div
      ref={row}
      role="group"
      aria-label="More keys"
      className="mt-2 flex shrink-0 items-center gap-1.5 overflow-x-auto scrollbar-none"
      style={{ maskImage: `linear-gradient(90deg, ${more.left ? 'transparent' : '#000'}, #000 2rem calc(100% - 2rem), ${more.right ? 'transparent' : '#000'})` }}
    >
      {k('Esc', '\x1b')}
      {k('Tab', '\t')}
      <KeyButton onPress={onCtrl} pressed={ctrl}>
        Ctrl
      </KeyButton>
      {k('^C', '\x03', 'Ctrl C')}
      {k(<ArrowLeft />, '\x1b[D', 'Left')}
      {k(<ArrowUp />, '\x1b[A', 'Up')}
      {k(<ArrowDown />, '\x1b[B', 'Down')}
      {k(<ArrowRight />, '\x1b[C', 'Right')}
      <KeyButton onPress={onPaste}>Paste</KeyButton>
      {k('|', '|')}
      {k('~', '~')}
    </div>
  )
}

/** a finger that moved further than this was scrolling the row, not pressing a key */
const TAP_SLOP_PX = 8

function KeyButton({ children, onPress, pressed, ...rest }: { children: ReactNode; onPress: () => void; pressed?: boolean; 'aria-label'?: string }) {
  const down = useRef<{ x: number; y: number; id: number } | null>(null)
  return (
    <Button
      variant="outline"
      size="sm"
      aria-pressed={pressed}
      aria-label={rest['aria-label']}
      className={cn('h-11 min-w-11 rounded-xl px-2.5 font-mono text-[12.5px]', pressed && 'border-brand bg-brand-soft text-brand-text')}
      // pointerdown + preventDefault: the terminal keeps focus and the phone keyboard stays up. The key
      // is sent on release, and only for a tap: a swipe along the row scrolls it without typing.
      onPointerDown={(e) => {
        e.preventDefault()
        down.current = { x: e.clientX, y: e.clientY, id: e.pointerId }
      }}
      onPointerMove={(e) => {
        const d = down.current
        if (d && d.id === e.pointerId && Math.hypot(e.clientX - d.x, e.clientY - d.y) > TAP_SLOP_PX) down.current = null
      }}
      onPointerCancel={() => {
        down.current = null
      }}
      onPointerLeave={() => {
        down.current = null
      }}
      onPointerUp={(e) => {
        const d = down.current
        down.current = null
        if (d && d.id === e.pointerId && Math.hypot(e.clientX - d.x, e.clientY - d.y) <= TAP_SLOP_PX) onPress()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onPress()
        }
      }}
    >
      {children}
    </Button>
  )
}
