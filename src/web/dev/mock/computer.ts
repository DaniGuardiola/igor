// The computer's state, its first start, and taking it over. Its panels are in ../mock-computer.ts.
import type { Hono } from 'hono'
import type { ComputerSetup, Takeover } from '../../../shared/types'
import { mockComputerOn, mockImageStatus, registerComputerMock, resetComputerMock, setMockComputerOn } from '../mock-computer'
import { agentById } from './agents'
import { appEvent, SPEED } from './state'
import { custom } from './threads'

export let takeovers = new Map<string, Takeover>()

/** the computer's first start: when it began, or 'failed'; null once it's done */
let setupAt: number | 'failed' | null = null
const SETUP: { step: ComputerSetup['step']; ms: number }[] = [
  { step: 'vm', ms: 6_000 },
  { step: 'download', ms: 24_000 },
  { step: 'test', ms: 6_000 },
  { step: 'start', ms: 4_000 },
]
function mockSetup(): ComputerSetup | null {
  if (typeof setupAt !== 'number') return null
  let t = (Date.now() - setupAt) / SPEED
  for (const { step, ms } of SETUP) {
    if (t < ms) return { step, fraction: step === 'download' ? t / ms : null, progress: step === 'download' ? `${((2.4 * t) / ms).toFixed(1)} of 2.4 GB` : null }
    t -= ms
  }
  setupAt = null
  // like the real server: sign-ins can be read (and done) now
  setTimeout(() => appEvent({ type: 'brains.changed' }), 0)
  return null
}
/** nothing can run in it yet */
export const settingUp = () => !!mockSetup() || setupAt === 'failed'

export function resetComputer(fresh: boolean) {
  takeovers = new Map()
  resetComputerMock()
  setupAt = fresh ? Date.now() : null
}

const FAKE_DESKTOP = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
html,body{margin:0;height:100%;font-family:system-ui,sans-serif;overflow:hidden}
body{background:radial-gradient(120% 90% at 20% 10%,#3b4a6b 0%,#1d2333 55%,#121520 100%)}
.bar{position:absolute;top:0;left:0;right:0;height:28px;background:rgba(15,17,24,.85);color:#cfd3dc;font-size:12px;display:flex;align-items:center;gap:14px;padding:0 12px}
.win{position:absolute;left:8%;top:12%;width:72%;height:72%;background:#f6f6f4;border-radius:10px;box-shadow:0 30px 80px rgba(0,0,0,.5);overflow:hidden}
.chrome{height:38px;background:#e6e5e1;display:flex;align-items:center;gap:8px;padding:0 12px}
.dot{width:11px;height:11px;border-radius:50%}
.url{flex:1;margin-left:16px;height:24px;border-radius:12px;background:#fff;color:#666;font-size:12px;display:flex;align-items:center;padding:0 12px}
.page{padding:32px 40px;color:#222}
.h{font-size:22px;font-weight:600;margin-bottom:18px}
.cap{width:300px;border:1px solid #ccc;border-radius:6px;padding:14px;background:#fff;display:flex;align-items:center;gap:12px;font-size:14px}
.box{width:24px;height:24px;border:2px solid #999;border-radius:3px}
.row{height:12px;border-radius:6px;background:#e3e2de;margin:12px 0;width:60%}
</style></head><body><div class="bar"><b>Activities</b><span>Chromium</span><span style="margin-left:auto">Sun 6 Dec 09:41</span></div>
<div class="win"><div class="chrome"><span class="dot" style="background:#ff5f57"></span><span class="dot" style="background:#febc2e"></span><span class="dot" style="background:#28c840"></span><div class="url">https://trains.example.com/journeys</div></div>
<div class="page"><div class="h">Porto → Lisbon · 16 Jan</div><div class="row"></div><div class="row" style="width:45%"></div><div class="row" style="width:52%"></div><br><div class="cap"><div class="box"></div>I'm not a robot</div></div></div></body></html>`

export function computerRoutes(app: Hono) {
  app.get('/api/computer', (c) => {
    const active = [...takeovers.values()].find((t) => t.status === 'requested' || t.status === 'active') ?? null
    const setup = mockSetup()
    if (setup) return c.json({ state: 'starting', detail: 'Getting the computer ready (first time only)', setup, viewUrl: null, takeover: null, image: mockImageStatus() })
    if (setupAt === 'failed') return c.json({ state: 'stopped', detail: "The computer image isn't ready: couldn't download it (no internet connection).", viewUrl: null, takeover: null })
    if (!mockComputerOn()) return c.json({ state: 'stopped', detail: null, viewUrl: '/computer/', takeover: null, image: mockImageStatus() })
    return c.json({ state: 'running', detail: null, viewUrl: '/computer/', takeover: active, image: mockImageStatus() })
  })
  /** screenshots of the computer being off: POST /__mock/computer/off (or on) */
  app.post('/__mock/computer/:state', (c) => {
    const state = c.req.param('state')
    setupAt = state === 'failed' ? 'failed' : null
    setMockComputerOn(state !== 'off')
    appEvent({ type: 'computer.changed' })
    return c.json({ ok: true })
  })
  app.post('/api/computer/start', (c) => {
    setMockComputerOn(true)
    if (setupAt === 'failed') {
      setupAt = Date.now()
      return c.json({ state: 'starting', detail: null, setup: mockSetup(), viewUrl: null, takeover: null })
    }
    return c.json({ state: 'running', detail: null, viewUrl: '/computer/', takeover: null, image: mockImageStatus() })
  })
  app.post('/api/computer/rollback', (c) => c.json({ state: 'running', detail: null, viewUrl: '/computer/', takeover: null, image: mockImageStatus() }))
  // Terminal (WebSocket, attached below) · Files · Health · What it sees
  registerComputerMock(
    app,
    (id) => agentById(id)?.name ?? null,
    () => appEvent({ type: 'agents.changed' }),
  )
  app.get('/api/takeovers/:token', (c) => {
    const t = takeovers.get(c.req.param('token'))
    if (t) return c.json(t)
    if (c.req.param('token') === 'demo') {
      const demo: Takeover = {
        id: 'demo',
        agentId: 'a-juniper',
        threadId: 't-juniper',
        reason: 'The train site wants a captcha before showing seats. Solve it and press Done.',
        status: 'requested',
        url: '/takeover/demo',
        createdAt: new Date().toISOString(),
      }
      takeovers.set('demo', demo)
      return c.json(demo)
    }
    return c.json({ error: 'This link has expired.' }, 404)
  })
  app.post('/api/takeovers/:token/done', async (c) => {
    const t = takeovers.get(c.req.param('token'))
    if (!t) return c.json({ error: 'This link has expired.' }, 404)
    const { outcome } = (await c.req.json()) as { outcome: 'done' | 'cant' }
    t.status = outcome === 'done' ? 'done' : 'cancelled'
    custom(t.threadId, null, 'igor.takeover', t)
    appEvent({ type: 'computer.changed' })
    return c.json(t)
  })

  // a stand-in for the live desktop view
  app.get('/computer/*', (c) => c.html(FAKE_DESKTOP))
}
