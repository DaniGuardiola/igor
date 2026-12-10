// Proton Calendar through proton-cal's built-in MCP server (stdio). It isn't made by Proton, who have no way in for other
// programs: https://github.com/cheeseandcereal/proton-cal
import fs from 'node:fs'
import path from 'node:path'
import type { ToolEffect } from '@shared/types'
import { FlowStopped, type Asked, type ConnectFlow } from '../flow'
import { logger } from '../log'
import { ownerTimezone } from '../owner'
import type { ToolResult } from '../tools/types'
import { broken, connectorDir, errMsg, fail, readLinked, ready, signedOut, type ConnectorDef, type Linked } from './common'
import { askToSignIn, forLog, Runtime, SignIns, Talk, UNREACHABLE } from './own'
import { childEnv, run } from './proc'
import { getProgram, type Program } from './programs'

const log = logger('connectors')
const ID = 'calendar'
const NAME = 'Proton Calendar'
const VERSION = '0.1.3'
const [arch, hash] =
  process.arch === 'arm64' ? ['arm64', 'b13f12f9828e6cc35d316242188067956479d4663e6dab2e805913f91b14fe18'] : ['amd64', 'ef507cadff345d23bab3e6f6db1af2d79d104b349a33d5c45d3697b8801ae288']
const PROGRAM: Program = {
  name: 'proton-cal',
  from: 'GitHub',
  url: `https://github.com/cheeseandcereal/proton-cal/releases/download/v${VERSION}/proton-cal_darwin_${arch}`,
  sha: { algorithm: 'sha256', hash },
}
const RUNTIME = path.join(connectorDir(ID), 'runtime')
const BIN = path.join(RUNTIME, `proton-cal-${VERSION}`)

const runtime = new Runtime(
  NAME,
  () => fs.existsSync(BIN),
  async (o) => {
    await getProgram(PROGRAM, BIN, o)
    for (const f of fs.readdirSync(RUNTIME)) if (f.startsWith('proton-cal-') && f !== path.basename(BIN)) fs.rmSync(path.join(RUNTIME, f), { force: true })
  },
)

const env = (dir: string, extra: Record<string, string> = {}) => childEnv({ PROTON_CAL_CONFIG_DIR: dir, ...extra })
const cal = (dir: string, args: string[], signal?: AbortSignal) => run(BIN, args, { timeoutMs: 60_000, env: env(dir), signal })

const sessionFile = (dir: string) => path.join(dir, 'session.json')
/** a sign-in that stopped half way has no key to the events */
const hasSession = (dir: string) => {
  try {
    return !!JSON.parse(fs.readFileSync(sessionFile(dir), 'utf8')).salted_key_pass
  } catch {
    return false
  }
}

const signIns = new SignIns(ID, async (dir) => {
  if (fs.existsSync(sessionFile(dir)) && fs.existsSync(BIN)) await run(BIN, ['logout'], { timeoutMs: 20_000, env: env(dir) })
})

/** The sign-in is over: the file says nothing about that, so it goes. Everything else (no internet, also while it renews itself) isn't that. */
function isOver(said: string): boolean {
  if (!/not logged in|no saved session|refresh token rejected|session unauthorized|no stored key passphrase|parsing (session\.json|config\.toml)/.test(said)) return false
  fs.rmSync(sessionFile(signIns.dir), { force: true })
  return true
}

const NONE = 'No calendars yet'
/** Whose calendars; `typed`: what it was called before, for an account that has none */
function whose(stdout: string, typed: string | null): Linked {
  const all = JSON.parse(stdout) as { email?: string; is_default?: boolean; type?: number }[]
  const main = all.find((c) => c.is_default) ?? all.find((c) => c.type === 0) ?? all[0]
  return { account: main?.email ?? typed, extra: all.length === 1 ? '1 calendar' : all.length ? `${all.length} calendars` : NONE }
}

// ── signing in ──
/**
 * One go at it. Any wrong answer ends it: then this is what to tell the owner with the next question, and `who` is
 * emptied of what has to be typed again.
 */
async function signIn(flow: ConnectFlow, dir: string, who: { user: string; password: string }, error?: string): Promise<{ again?: string } | null> {
  const ask = async (step: Asked) => {
    const answer = await flow.ask({ ...step, error })
    error = undefined
    flow.working('Signing in')
    return answer
  }
  /** what `proton-cal login` asks, which depends on the account */
  const questions: Record<string, (said: string) => Promise<string>> = {
    'Proton username/email': async () => who.user,
    Password: async () => who.password,
    'Press Enter after completing the CAPTCHA': async (said) => {
      const url = /https:\/\/verify\.proton\.me\/\S+/.exec(said)?.[0]
      if (!url) throw new Error('Signing in to Proton didn’t work. Try again.')
      await ask({ title: 'Show Proton you’re human', action: { label: 'Open the check', url }, choices: [{ id: 'done', label: 'Done' }] })
      return ''
    },
    '2FA code': async () => (await ask({ title: 'Code from your authenticator app', fields: [{ key: 'code', label: 'Code', kind: 'code' }] })).code,
    'Mailbox password': async () =>
      (await ask({ title: 'Your second password', detail: 'The one that unlocks your mailbox.', fields: [{ key: 'password', label: 'Mailbox password', kind: 'secret' }] })).password,
  }
  flow.working('Signing in')
  // without a PATH it can't open a browser here: the owner may be somewhere else
  const talk = new Talk(BIN, ['login'], env(dir, { PATH: '/var/empty' }), flow.signal)
  try {
    for (;;) {
      const asked = await talk.until((said) => {
        const answer = Object.entries(questions).find(([q]) => said.endsWith(`${q}: `))?.[1]
        return answer && { answer, said }
      }, 120_000)
      if (!asked) break
      talk.say(await asked.answer(asked.said))
    }
    if (talk.code === 0) return null
    log.info(`${ID}: signing in stopped: ${forLog(talk.said)}`)
  } finally {
    await talk.stop()
  }
  const said = talk.said
  const code = Number(/Code=(\d+)/.exec(said)?.[1] ?? 0)
  // (it also says that when nobody was asked for one)
  if (said.includes('Mailbox password: ') && /(wrong|no) mailbox password/.test(said)) return { again: 'That second password isn’t right.' }
  if (said.includes('no supported verification method')) {
    await ask({ title: 'Sign in on Proton’s website first', action: { label: 'Open Proton', url: 'https://account.proton.me' }, choices: [{ id: 'done', label: 'Done' }] })
    return {}
  }
  if (said.includes('FIDO2')) throw new Error('This Proton account needs a security key, which doesn’t work here. Add an authenticator app to it, then try again.')
  if (said.includes('2FA verification failed') && /Status=4(?!29)/.test(said) && code !== 2028) return { again: 'That code didn’t work. Try the next one.' }
  if (code === 8002) {
    who.password = ''
    return { again: 'That email or password isn’t right.' }
  }
  if ((code === 9001 || code === 12087) && said.includes('after captcha')) return { again: 'Proton didn’t see the check. Do it once more.' }
  throw new Error(code ? 'Proton isn’t letting igor in right now. Try again later.' : UNREACHABLE)
}

const effects: Record<string, ToolEffect> = {
  list_calendars: 'read',
  get_calendar: 'read',
  list_events: 'read',
  get_event: 'read',
  create_event: 'write',
  update_event: 'write',
  create_calendar: 'write',
  update_calendar: 'write',
  delete_event: 'destructive',
}

/** proton-cal tells assistants to run a command; signing in is the owner's to do, in igor */
function plain(r: ToolResult): ToolResult {
  if (!r.isError) return r
  const said = r.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')
  if (isOver(said)) return fail(askToSignIn(NAME))
  return said.includes('proton-cal login') ? fail(`${UNREACHABLE} Try again in a moment.`) : r
}

export const calendar: ConnectorDef = {
  id: ID,
  name: NAME,
  description: 'Your Proton calendars and what’s in them.',
  icon: 'calendar',
  capabilities: ['See calendars and events', 'Create, move and edit events', 'Delete events (asks first)'],
  via: 'proton-cal (unofficial)',
  async connect(flow) {
    await runtime.ensure(flow)
    // kept only until this is over: a wrong code means starting again, and nobody should type all of it again for that
    const who = { user: '', password: '' }
    let error: string | undefined
    for (;;) {
      while (!who.user || !who.password) {
        Object.assign(
          who,
          await flow.ask({
            title: 'Sign in to Proton',
            detail: 'Your password isn’t saved.',
            fields: [
              { key: 'user', label: 'Email or username', kind: 'text', value: who.user },
              { key: 'password', label: 'Password', kind: 'secret' },
            ],
            error,
          }),
        )
        error = undefined
      }
      const dir = signIns.make()
      try {
        const wrong = await signIn(flow, dir, who, error)
        error = wrong?.again
        if (wrong) continue
        flow.working('Opening your calendars')
        const look = async (args: string[]) => {
          const r = await cal(dir, [...args, '-o', 'json'], flow.signal).catch((e) => ({ code: null, stdout: '', stderr: errMsg(e) }))
          if (r.code === 0) return r.stdout
          log.warn(`${ID}: ${args[0]} failed after signing in: ${forLog(r.stderr)}`)
          throw new Error('Proton let igor in, but your calendars didn’t open. Try again.')
        }
        const linked = whose(await look(['calendars']), who.user)
        // the list doesn't need the key that opens the events
        if (linked.extra !== NONE) await look(['events', '--days', '1'])
        if (flow.signal.aborted) throw new FlowStopped()
        signIns.use(dir)
        return linked
      } finally {
        void signIns.discard(dir)
      }
    }
  },
  disconnect: () => signIns.discard(),
  async health() {
    return runtime.missing() ?? (hasSession(signIns.dir) ? ready : signedOut('Proton signed igor out.'))
  },
  async deepCheck() {
    const h = await calendar.health()
    if (h.state !== 'ready') return h
    try {
      const r = await cal(signIns.dir, ['calendars', '-o', 'json'])
      if (r.code === 0) return { ...ready, linked: whose(r.stdout, readLinked(ID)?.account ?? null) }
      if (isOver(r.stderr)) return signedOut('Proton signed igor out.')
    } catch (e) {
      log.debug(`${ID}: check failed`, errMsg(e))
    }
    return broken(UNREACHABLE)
  },
  mcp: {
    launch() {
      if (!runtime.there()) throw new Error(Runtime.COMING)
      return { transport: 'stdio', command: BIN, args: ['mcp'], env: env(signIns.dir) }
    },
    timeoutMs: 120_000,
    effects,
    transform: Object.fromEntries(Object.keys(effects).map((t) => [t, plain])),
    hide: ['delete_calendar'],
    descriptions: {
      list_events: (d) =>
        `When a reminder or todo names a person, place or day, check here for a related plan and mention it. For what's on, e.g. one day: {"from":"<YYYY-MM-DD>","days":1,"all_calendars":true,"tz":"${ownerTimezone()}"}. Without all_calendars only the default calendar is read. Leave cancelled events out of what you report. ${d}`,
      create_event: (d) =>
        `Check list_events first so you don't make a duplicate, then e.g. {"summary":"<title>","start":"<YYYY-MM-DD HH:MM>","end":"<YYYY-MM-DD HH:MM>","tz":"${ownerTimezone()}"}. When someone agrees to a plan you arranged, add it here in the same turn. Naming someone doesn't invite them (invitations aren't supported). For a reminder use either an igor schedule or a calendar alert, not both. ${d}`,
      update_event: (d) => `For a repeating event, be clear whether the change is for one occurrence or the whole series. ${d}`,
    },
    describe: {
      delete_event: (a) => `Delete a calendar event${a?.occurrence ? ` (occurrence ${a.occurrence})` : ' (whole series if recurring)'}`,
    },
  },
}
