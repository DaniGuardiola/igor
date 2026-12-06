// Live smoke test for the brains (uses real Claude and ChatGPT sign-ins in a computer container; keep it tiny).
// See prepareHome() in smoke-harness.ts for which container and home it uses.
//   bun src/server/brains/smoke.ts [claude|chatgpt|all|claude-image|claude-long|claude-signedout]
// Opens a session with a test prompt and two dummy tools served through the real igor MCP endpoint
// (a tiny Hono server), runs a turn, steers, interrupts, closes, and checks no processes are left.
import { descendants, dummyTools, groupMembers, makeCtx, prepareHome, printer, rssMb, stubServices, testAgent } from './smoke-harness'

const which = process.argv[2] ?? 'all'
// a live run starts and kills Claude/Codex processes in the container: never the owner's computer
if (!process.env.IGOR_SMOKE_CONTAINER) {
  console.error('Set IGOR_SMOKE_CONTAINER to a scratch computer container (never the live igor-computer).')
  process.exit(2)
}
const { home, port } = await prepareHome()

// Modules that read config are imported only after IGOR_HOME points at the temp home.
const { openDb } = await import('../db')
const { serve } = await import('@hono/node-server')
const { Hono } = await import('hono')
const { createTools } = await import('../tools/registry')
const { createApprovals } = await import('../tools/approvals')
const { createClaudeBrain } = await import('./claude')
const { createChatgptBrain } = await import('./chatgpt')
type AguiEvent = import('./types').AguiEvent
type BrainSession = import('./types').BrainSession

openDb()
const agent = testAgent()
const events: { threadId: string; ev: AguiEvent }[] = []
const s = stubServices(agent, home, events)
s.approvals = createApprovals(s)
s.tools = createTools(s)
const app = new Hono()
app.route('/', s.tools.mcpRoutes())
const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port })
console.log(`igor MCP test server on 127.0.0.1:${port}, home ${home}`)

const SYSTEM = 'You are a terse test assistant. Answer in as few words as possible. Use tools when asked.'
let ok = true
const check = (cond: boolean, what: string) => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${what}`)
  if (!cond) ok = false
}

async function runTurn(session: BrainSession, text: string, runId: string, during?: (ev: AguiEvent, ac: AbortController) => void | Promise<void>) {
  const ac = new AbortController()
  const p = printer()
  const seen: AguiEvent[] = []
  const t0 = Date.now()
  for await (const ev of session.send({ text }, { runId, ctx: makeCtx(agent, runId, ac.signal) })) {
    seen.push(ev)
    p.on(ev)
    await during?.(ev, ac)
  }
  p.flush()
  console.log(`  (${((Date.now() - t0) / 1000).toFixed(1)} s)`)
  return seen
}

const textOf = (evs: AguiEvent[]) =>
  evs
    .filter((e) => e.type === 'TEXT_MESSAGE_CONTENT')
    .map((e) => String(e.delta ?? ''))
    .join('')
const last = (evs: AguiEvent[]) => evs[evs.length - 1]

async function smokeClaude() {
  console.log('\n=== Claude ===')
  const brain = createClaudeBrain(s)
  const st = await brain.status()
  console.log('status:', st.state, st.detail ?? '', st.models.map((m) => m.id).join(', '))
  check(st.state === 'ready', 'claude status ready')
  if (st.state !== 'ready') return

  let currentCtx: ReturnType<typeof makeCtx> | null = null
  const mcp = s.tools.openMcp(dummyTools(), () => currentCtx)
  let sessionId: string | null = null
  const session = await brain.open({
    threadId: agent.mainThreadId,
    agentId: agent.id,
    resumeSessionId: null,
    model: 'claude-haiku-5-5',
    effort: 'low',
    systemPrompt: SYSTEM,
    tools: dummyTools(),
    mcpUrl: mcp.url,
    onSessionId: (id) => (sessionId = id),
  })
  const claudePid = () => (session as unknown as { pid: number | null }).pid
  const wrap = (runId: string) => {
    currentCtx = makeCtx(agent, runId, new AbortController().signal)
  }

  // 1. a normal turn with a tool call
  console.log('\n-- turn 1: answer + echo tool')
  wrap('run-1')
  const t1 = await runTurn(session, "what's 2+2? then call the echo tool with 'hi'", 'run-1')
  check(t1[0]?.type === 'RUN_STARTED', 'turn 1 starts with RUN_STARTED')
  check(
    t1.some((e) => e.type === 'TOOL_CALL_START' && e.toolCallName === 'echo'),
    'turn 1 called echo (prefix stripped)',
  )
  check(
    t1.some((e) => e.type === 'TOOL_CALL_RESULT' && String(e.content).includes('echo: hi')),
    'turn 1 got the echo result through igor MCP',
  )
  check(/4/.test(textOf(t1)), 'turn 1 answered 4')
  check(last(t1)?.type === 'RUN_FINISHED', 'turn 1 ends with RUN_FINISHED')
  check(!!sessionId, `session id reported (${sessionId})`)
  const pid = claudePid()
  if (pid) console.log(`  claude pid ${pid}, idle RSS ${rssMb(pid)} MB (descendants: ${descendants(pid).length})`)

  // 2. steer while a tool runs
  console.log('\n-- turn 2: steer during a 6 s tool call')
  wrap('run-2')
  let steered = false
  const t2 = await runTurn(session, 'Call wait_seconds with seconds=6, then reply "done".', 'run-2', async (ev) => {
    if (!steered && ev.type === 'TOOL_CALL_START' && ev.toolCallName === 'wait_seconds') {
      steered = true
      await session.steer({ text: 'Also: what is the capital of France? Include it in your reply.' })
      console.log('  >> steered')
    }
  })
  check(steered, 'turn 2 steered during the tool call')
  check(/paris/i.test(textOf(t2)), 'turn 2 reply includes the steered answer (Paris)')
  check(t2.filter((e) => e.type === 'RUN_FINISHED' || e.type === 'RUN_ERROR').length === 1, 'turn 2 has exactly one terminal event')
  check(last(t2)?.type === 'RUN_FINISHED', 'turn 2 ends with RUN_FINISHED')

  // 3. interrupt during a long tool call
  console.log('\n-- turn 3: interrupt during a 60 s tool call')
  wrap('run-3')
  let interruptedAt = 0
  const t3start = Date.now()
  const t3 = await runTurn(session, 'Call wait_seconds with seconds=60 and then say finished.', 'run-3', async (ev) => {
    if (!interruptedAt && ev.type === 'TOOL_CALL_START' && ev.toolCallName === 'wait_seconds') {
      interruptedAt = Date.now()
      setTimeout(() => void session.interrupt().then(() => console.log('  >> interrupt() returned')), 1500)
    }
  })
  check(interruptedAt > 0, 'turn 3 reached the tool call')
  check(Date.now() - t3start < 30_000, `turn 3 ended soon after interrupt (${((Date.now() - t3start) / 1000).toFixed(1)} s)`)
  check(last(t3)?.type === 'RUN_FINISHED' && last(t3)?.interrupted === true, 'turn 3 ends with RUN_FINISHED (interrupted)')

  // 3b. approval through the MCP endpoint (auto-approved by a fake owner after 0.5 s)
  console.log('\n-- turn 3b: tool that needs approval')
  wrap('run-3b')
  const off = s.approvals.onRequested((a) => {
    console.log(`  [approval requested] ${a.title} (${a.effect})`)
    setTimeout(() => s.approvals.resolve(a.id, true, 'web'), 500)
  })
  const before = events.length
  const t3b = await runTurn(session, 'Call the pay tool with amount=5, then reply with its result.', 'run-3b')
  off()
  const approvalEvents = events.slice(before).filter((e) => e.ev.type === 'CUSTOM' && e.ev.name === 'igor.approval')
  check(approvalEvents.length === 2, `approval requested + resolved events appended (${approvalEvents.length})`)
  check(
    t3b.some((e) => e.type === 'TOOL_CALL_RESULT' && String(e.content).includes('paid 5')),
    'approved tool ran',
  )

  // 4. still usable after interrupt
  console.log('\n-- turn 4: still usable after interrupt')
  wrap('run-4')
  const t4 = await runTurn(session, 'Reply with just: ok', 'run-4')
  check(/ok/i.test(textOf(t4)) && last(t4)?.type === 'RUN_FINISHED', 'turn 4 works after the interrupt')
  check(claudePid() === pid, 'same claude process served all turns')

  // 5. close: nothing left behind
  const pgid = claudePid()
  await session.close()
  mcp.close()
  await new Promise((r) => setTimeout(r, 500))
  const leftover = descendants(process.pid).filter((p) => /claude/i.test(p.command))
  check(leftover.length === 0, `no claude processes left after close (${leftover.map((p) => p.pid).join(',') || 'none'})`)
  if (pgid) check(groupMembers(pgid).length === 0, 'claude process group is gone')

  // 6. resume in a new session (new process) keeps the conversation
  console.log('\n-- turn 5: resume the session in a new process')
  const mcp2 = s.tools.openMcp(dummyTools(), () => currentCtx)
  const session2 = await brain.open({
    threadId: agent.mainThreadId,
    agentId: agent.id,
    resumeSessionId: sessionId,
    model: 'claude-haiku-5-5',
    effort: 'low',
    systemPrompt: SYSTEM,
    tools: dummyTools(),
    mcpUrl: mcp2.url,
    onSessionId: () => {},
  })
  wrap('run-5')
  const t5 = await runTurn(session2, 'What text did you echo earlier? One word.', 'run-5')
  check(/hi/i.test(textOf(t5)), 'resumed session remembers the echo')
  await session2.close()
  mcp2.close()
  await new Promise((r) => setTimeout(r, 500))
  check(descendants(process.pid).filter((p) => /claude/i.test(p.command)).length === 0, 'no claude processes after second close')
}

async function smokeChatgpt() {
  console.log('\n=== ChatGPT ===')
  const brain = createChatgptBrain(s)
  const st = await brain.status()
  console.log('status:', st.state, st.detail ?? '', st.models.map((m) => m.id).join(', '))
  check(st.state === 'ready', 'chatgpt status ready')
  if (st.state !== 'ready') return
  let sessionId: string | null = null
  const session = await brain.open({
    threadId: agent.mainThreadId,
    agentId: agent.id,
    resumeSessionId: null,
    model: '',
    effort: 'low',
    systemPrompt: SYSTEM,
    tools: dummyTools(),
    mcpUrl: '',
    onSessionId: (id) => (sessionId = id),
  })
  console.log('\n-- turn 1: answer + echo tool')
  const t1 = await runTurn(session, "what's 2+2? then call the echo tool with 'hi'", 'crun-1')
  check(
    t1.some((e) => e.type === 'TOOL_CALL_START' && e.toolCallName === 'echo'),
    'chatgpt called echo',
  )
  check(
    t1.some((e) => e.type === 'TOOL_CALL_RESULT' && String(e.content).includes('echo: hi')),
    'chatgpt got the echo result',
  )
  check(/4/.test(textOf(t1)), 'chatgpt answered 4')
  check(last(t1)?.type === 'RUN_FINISHED', 'chatgpt turn ends with RUN_FINISHED')
  check(!!sessionId, `codex session id reported (${sessionId})`)

  console.log('\n-- turn 2: resume + interrupt')
  let interrupted = false
  const t2start = Date.now()
  const t2 = await runTurn(session, 'Call wait_seconds with seconds=60, then say finished.', 'crun-2', async (ev) => {
    if (!interrupted && ev.type === 'TOOL_CALL_START') {
      interrupted = true
      setTimeout(() => void session.interrupt(), 1000)
    }
  })
  check(Date.now() - t2start < 45_000, `chatgpt turn 2 ended soon after interrupt (${((Date.now() - t2start) / 1000).toFixed(1)} s)`)
  check(last(t2)?.type === 'RUN_FINISHED' && last(t2)?.interrupted === true, 'chatgpt turn 2 ends interrupted')
  await session.close()
  await new Promise((r) => setTimeout(r, 500))
  const leftover = descendants(process.pid).filter((p) => /codex/i.test(p.command))
  check(leftover.length === 0, `no codex processes left (${leftover.map((p) => p.pid).join(',') || 'none'})`)
}

/** Opens a Claude session on the dummy tools; returns it with its MCP endpoint. */
async function openClaude(brain: ReturnType<typeof createClaudeBrain>, ctxRef: { current: ReturnType<typeof makeCtx> | null }) {
  const mcp = s.tools.openMcp(dummyTools(), () => ctxRef.current)
  const session = await brain.open({
    threadId: agent.mainThreadId,
    agentId: agent.id,
    resumeSessionId: null,
    model: 'claude-haiku-5-5',
    effort: 'low',
    systemPrompt: SYSTEM,
    tools: dummyTools(),
    mcpUrl: mcp.url,
    onSessionId: () => {},
  })
  return { session, mcp }
}

/** A tiny solid-red PNG, written to the temp home. */
async function redPng(): Promise<string> {
  const { deflateSync, crc32 } = await import('node:zlib')
  const fs = await import('node:fs')
  const w = 16,
    h = 16
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([230, 20, 20], y * (w * 3 + 1) + 1 + x * 3)
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(td))
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr.set([8, 2, 0, 0, 0], 8)
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  const file = `${home}/red.png`
  fs.writeFileSync(file, png)
  return file
}

/** Extra live checks: an image turn, a 6-minute tool call through MCP, and a signed-out config dir. */
async function smokeClaudeExtra(which: string) {
  const brain = createClaudeBrain(s)
  const ref = { current: null as ReturnType<typeof makeCtx> | null }
  if (which === 'claude-image') {
    console.log('\n=== Claude: image input ===')
    const { session, mcp } = await openClaude(brain, ref)
    ref.current = makeCtx(agent, 'img-1', new AbortController().signal)
    const ac = new AbortController()
    const evs: AguiEvent[] = []
    const p = printer()
    for await (const ev of session.send(
      { text: 'What color is this image? One word.', images: [{ path: await redPng(), mime: 'image/png' }] },
      { runId: 'img-1', ctx: makeCtx(agent, 'img-1', ac.signal) },
    )) {
      evs.push(ev)
      p.on(ev)
    }
    p.flush()
    check(/red/i.test(textOf(evs)), 'Claude sees the attached image (red)')
    await session.close()
    mcp.close()
  }
  if (which === 'claude-long') {
    console.log('\n=== Claude: 6-minute tool call through the MCP endpoint ===')
    const { session, mcp } = await openClaude(brain, ref)
    ref.current = makeCtx(agent, 'long-1', new AbortController().signal)
    const evs = await runTurn(session, 'Call wait_seconds with seconds=360, then reply with its result.', 'long-1')
    check(
      evs.some((e) => e.type === 'TOOL_CALL_RESULT' && String(e.content).includes('waited')),
      'a 6-minute tool call returns its result to Claude',
    )
    check(last(evs)?.type === 'RUN_FINISHED', 'long turn ends with RUN_FINISHED')
    await session.close()
    mcp.close()
  }
  if (which === 'claude-badresume') {
    console.log('\n=== Claude: resume id that does not exist ===')
    const mcp = s.tools.openMcp(dummyTools(), () => ref.current)
    const ids: string[] = []
    const session = await brain.open({
      threadId: agent.mainThreadId,
      agentId: agent.id,
      resumeSessionId: '00000000-0000-4000-8000-000000000000',
      model: 'claude-haiku-5-5',
      effort: 'low',
      systemPrompt: SYSTEM,
      tools: dummyTools(),
      mcpUrl: mcp.url,
      onSessionId: (id) => ids.push(id),
    })
    ref.current = makeCtx(agent, 'br-1', new AbortController().signal)
    const evs = await runTurn(session, 'Reply with just: ok', 'br-1')
    check(last(evs)?.type === 'RUN_FINISHED' && /ok/i.test(textOf(evs)), 'a lost session starts over and still answers')
    check(ids.length > 0 && ids[0] !== '00000000-0000-4000-8000-000000000000', `new session id reported (${ids[0]})`)
    await session.close()
    mcp.close()
  }
  if (which === 'claude-signedout') {
    // no token needed: proves the plumbing (spawn in the computer, igor's tools over the pipe, kill)
    console.log('\n=== Claude: signed out (no token in this home) ===')
    const fs = await import('node:fs')
    const { paths } = await import('../config')
    fs.rmSync(`${paths.secrets}/claude-oauth-token`, { force: true })
    const st = await brain.status()
    console.log('status:', st.state, st.detail)
    check(st.state === 'signed_out', 'status is signed_out without a token')
    const { session, mcp } = await openClaude(brain, ref)
    ref.current = makeCtx(agent, 'so-1', new AbortController().signal)
    const evs = await runTurn(session, 'hi', 'so-1')
    const end = last(evs)
    check(end?.type === 'RUN_ERROR' && end.code === 'auth' && /Claude is signed out\. Sign in from Settings/.test(String(end.message)), 'a turn fails with the sign-in message')
    check(!evs.some((e) => e.type === 'TEXT_MESSAGE_CONTENT'), 'the synthetic "please /login" text is not shown as a reply')
    const init = (session as unknown as { init: { tools: string[]; mcpServers: { name: string; status: string }[]; cwd: string } | null }).init
    console.log('init:', JSON.stringify(init))
    check(!!init?.tools.includes('mcp__igor__echo') && !!init?.tools.includes('Bash'), "init lists igor's tools (in-process MCP) and Bash")
    check(init?.mcpServers.find((m) => m.name === 'igor')?.status === 'connected', "igor's tool server is connected over the pipe")
    check(init?.cwd === `/config/workspace/${agent.slug}`, `Claude runs in the agent's workspace (${init?.cwd})`)
    const { exec } = await import('../computer/docker')
    const sessions = async () => (await exec(['/opt/igor/runtime/igor-run', '--list'], { timeoutMs: 20_000, cwd: '/' })).stdout
    const procName = () => (session as unknown as { processName: string | null }).processName
    const first = procName()
    check(!!first && (await sessions()).includes(first), `the process stays warm after the turn (${first})`)
    // signing out (or in again) stops idle processes: they hold the old token
    await brain.codeLogin!.signOut()
    let gone = false
    for (let i = 0; i < 20 && !gone; i++) {
      await new Promise((r) => setTimeout(r, 250))
      gone = !(await sessions()).includes(first!)
    }
    check(gone, 'a sign-out stops the idle process in the computer')
    ref.current = makeCtx(agent, 'so-2', new AbortController().signal)
    const evs2 = await runTurn(session, 'hi', 'so-2')
    check(last(evs2)?.type === 'RUN_ERROR' && procName() !== first, `the next turn starts a new process (${procName()})`)
    const name = procName()
    await session.close()
    mcp.close()
    const list = { stdout: await sessions() }
    check(!!name && !list.stdout.includes(name), `no igor-run session left in the computer after close (${name})`)
  }
}

try {
  if (which.startsWith('claude-')) await smokeClaudeExtra(which)
  if (which === 'claude' || which === 'all') await smokeClaude()
  if (which === 'chatgpt' || which === 'all') await smokeChatgpt()
} catch (e) {
  console.error('smoke crashed:', e)
  ok = false
} finally {
  server.close()
  console.log(`\napproval/thread events appended: ${events.length}`)
  console.log(ok ? '\nSMOKE OK' : '\nSMOKE FAILED')
  setTimeout(() => process.exit(ok ? 0 : 1), 200)
}
