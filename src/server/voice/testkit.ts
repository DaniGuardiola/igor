// For the tests of a call: an engine that hears what the test says, a chat that writes what the test writes, and a clock.
import { DOWN_RATE, type CallToClient } from '@shared/voice'
import { Call, type Chat, type CallOptions, type Device, type Left } from './call'
import type { Engine } from './engine'

/** what the voice takes for a word */
export const WORD_MS = 300
const FRAME = 512

export function pretendEngine() {
  const said: { from: number; to: number; text: string }[] = []
  const spoke: string[] = []
  let at = 0
  let given = 0
  const frame = (p: number) => {
    at = given += FRAME
    engine.onSpeech?.(p, given)
  }
  const engine = {
    onSpeech: null as Engine['onSpeech'],
    onGone: null as Engine['onGone'],
    spoke,
    get at() {
      return at
    },
    /** silence: what is heard comes through `loud` */
    hear(pcm: Buffer) {
      for (let n = 0; n + FRAME <= pcm.length >> 1; n += FRAME) frame(0.02)
    },
    /** from now on somebody says this, for so many frames of `loud` */
    will: (text: string, frames: number) => void said.push({ from: given, to: given + frames * FRAME, text }),
    loud: () => frame(0.9),
    /** how it's heard waits for this */
    slow: null as Promise<void> | null,
    async words(from: number, to: number) {
      await engine.slow
      return said
        .filter((s) => s.to > from && s.from < to)
        .map((s) =>
          s.to <= to
            ? s.text
            : s.text
                .split(' ')
                .slice(0, Math.ceil((s.text.split(' ').length * (to - s.from)) / (s.to - s.from)))
                .join(' '),
        )
        .join(' ')
    },
    async *speak(text: string) {
      spoke.push(text)
      yield Buffer.alloc(((text.split(' ').length * WORD_MS) / 1000) * DOWN_RATE * 2)
    },
    async close() {},
  }
  return engine satisfies Engine
}

export function pretendChat() {
  const fns = new Set<(ev: Record<string, unknown>) => void>()
  const workers = new Set<(ev: Record<string, unknown>, runId: string | null) => void>()
  const chat = {
    isGoing: false,
    /** it has used a tool: cutting in doesn't end it */
    isWorking: false,
    said: [] as { text: string; context?: string }[],
    stops: 0,
    cuts: 0,
    async say(text: string, context?: string) {
      chat.said.push(context === undefined ? { text } : { text, context })
    },
    cutIn() {
      if (!chat.isGoing || chat.isWorking) return false
      chat.cuts++
      chat.over()
      return true
    },
    async stop() {
      chat.stops++
      chat.over('interrupted')
    },
    isRunning: () => chat.isGoing,
    onEvent(fn: (ev: Record<string, unknown>) => void) {
      fns.add(fn)
      return () => void fns.delete(fn)
    },
    onWork(fn: (ev: Record<string, unknown>, runId: string | null) => void) {
      workers.add(fn)
      return () => void workers.delete(fn)
    },
    /** what the call had put in the chat */
    puts: [] as string[],
    put: (messageId: string) => void chat.puts.push(messageId),
    /** what they didn't hear, of which message or turn */
    gaps: {} as Record<string, [number, number][]>,
    missed(of: string, stretches: [number, number][]) {
      chat.gaps[of] = stretches.map((x) => [...x])
      // a stored message is marked at once, and told of again
      if (chat.stored.has(of)) chat.igor('igor.message', chat.stored.get(of))
    },
    stored: new Map<string, unknown>(),
    /** in the main chat, with what was handed over */
    work: (ev: Record<string, unknown>, runId = 'w1') => workers.forEach((fn) => fn(ev, runId)),
    works: (status: string, runId = 'w1') => chat.work({ type: 'CUSTOM', name: 'igor.run', value: { runId, status, call: true } }, runId),
    /** … said something */
    tells(text: string, id = 'n1', source = 'call') {
      chat.stored.set(id, { id, role: 'assistant', runId: null, source, parts: [{ type: 'text', text }] })
      chat.igor('igor.message', chat.stored.get(id))
    },
    emit: (ev: Record<string, unknown>) => fns.forEach((fn) => fn(ev)),
    igor: (name: string, value: unknown) => chat.emit({ type: 'CUSTOM', name, value }),
    /** a turn begins */
    begin(runId = 'r1', o: { private?: true } = {}) {
      chat.isGoing = true
      chat.isWorking = false
      chat.runId = runId
      chat.igor('igor.run', { runId, status: 'running', ...o })
    },
    runId: '',
    write(messageId: string, text: string) {
      chat.emit({ type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' })
      for (const delta of text.match(/[^]{1,7}/g) ?? []) chat.emit({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta })
      chat.emit({ type: 'TEXT_MESSAGE_END', messageId })
    },
    tool(toolCallId: string, name: string) {
      chat.isWorking = true
      chat.emit({ type: 'TOOL_CALL_START', toolCallId, toolCallName: `mcp__igor__${name}` })
    },
    result: (toolCallId: string) => chat.emit({ type: 'TOOL_CALL_RESULT', toolCallId, content: 'ok' }),
    over(status = 'done') {
      if (!chat.isGoing) return
      chat.isGoing = false
      chat.igor('igor.run', { runId: chat.runId, status })
    },
  }
  return chat satisfies Chat
}

const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

export function pretendCall(o: Pick<CallOptions, 'greet' | 'waiting' | 'work' | 'approval'> & { hands?: CallOptions['hands']; before?: (chat: ReturnType<typeof pretendChat>) => void } = {}) {
  const engine = pretendEngine()
  const chat = pretendChat()
  o.before?.(chat)
  const got: CallToClient[] = []
  let now = 1_000_000
  const timers = new Set<{ at: number; fn: () => void }>()
  /** the device's player: clips one after the other, each as long as its audio */
  const clips: { n: number; ms: number; at: number; over: boolean }[] = []
  const device: Device = {
    send(m) {
      got.push(m)
      if (m.type === 'hush') for (const c of clips) if (c.n <= m.upTo) c.over = true
    },
    audio(n, pcm) {
      let c = clips.find((x) => x.n === n)
      if (!c) clips.push((c = { n, ms: 0, at: 0, over: false }))
      c.ms += pcm.length / 2 / (DOWN_RATE / 1000)
    },
  }
  let ended: string | null = null
  let left: Left | null = null
  const call = new Call(engine, device, chat, {
    greet: o.greet,
    waiting: o.waiting,
    work: o.work,
    approval: o.approval,
    hands: o.hands ?? 'free',
    onEnd(reason, _why, rest) {
      ended = reason
      left = rest
    },
    now: () => now,
    after(ms, fn) {
      const t = { at: now + ms, fn }
      timers.add(t)
      return () => timers.delete(t)
    },
  })
  const STEP = 32
  /** time goes by; the microphone hears nothing unless `hears` */
  async function pass(ms: number, hears = () => engine.hear(Buffer.alloc(FRAME * 2))) {
    for (let t = 0; t < ms; t += STEP) {
      now += STEP
      hears()
      const c = clips.find((x) => !x.over)
      if (c) {
        c.at += STEP
        if (c.at >= c.ms) c.over = true
        call.played(c.n, Math.min(c.at, c.ms), c.over)
      }
      for (const timer of Array.from(timers)) if (timer.at <= now && timers.delete(timer)) timer.fn()
      await settle()
    }
  }
  return {
    call,
    chat,
    engine,
    device,
    got,
    /** the line breaks: what the device was playing is gone */
    drop: () => void clips.splice(0),
    pass,
    ended: () => ended,
    left: () => left!,
    /** somebody says this, a third of a second for each word */
    async say(text: string) {
      const frames = Math.ceil((text.split(' ').length * 330) / STEP)
      engine.will(text, frames)
      await pass(frames * STEP, () => engine.loud())
    },
    state: () => got.findLast((m) => m.type === 'state')?.state,
    types: () => got.map((m) => m.type).filter((t) => t !== 'state'),
  }
}
