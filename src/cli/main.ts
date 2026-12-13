// The `igor` command (`bun igor` from source). Two kinds of commands, kept apart:
//   - those of a client (ask, assistants, computer, status, open) only talk to an igor over a connection;
//   - those that manage the igor of this machine (start, stop, restart, logs, uninstall) use src/service.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { NotRunningError, request, RequestError, type Connection } from '@shared/client'
import type { Agent, ComputerHealth, ComputerStatus, ServiceStatus, Thread } from '@shared/types'
import { IS_APP, paths } from '../server/config'
import { appBundle, COMMAND, openApp, VERSION } from '../service/install'
import { thisMachine } from '../service/local'
import * as service from '../service/service'
import { bold, CliError, dim, during, note, plain, print } from './terminal'

const HELP = `Usage: ${COMMAND} <command>

  open [--browser]          open igor${IS_APP ? ' (--browser: in your browser instead of the app)' : ' in your browser'}
  ask [assistant] "…"       ask something, and see the answer come in
                            (also: some-command | ${COMMAND} ask "what does this mean?")
  assistants                your assistants
  computer [shell]          how their computer is doing; "shell" opens one in it

  start, stop, restart      igor in the background, with the assistants' computer (a restart leaves that on)
  status                    is it running, and where
  logs [-f]                 what igor wrote down (-f: go on as it writes, -n: how many lines)
  backup [--to <folder>]    back up now (--to: every day from now on, to that folder)
  restore [backup]          go back to a backup: the newest, or this folder’s or file
  uninstall [--data]        take igor off this Mac; what your assistants know stays unless you add --data
  version, help

ask, assistants, computer and status take --json.
Exit codes: 0 fine, 1 failed, 2 not understood, 3 igor isn’t running.`

const NOT_RUNNING = `igor isn’t running. Start it with "${COMMAND} start".`

/** The igor the client commands talk to. Today there is one: this machine's. */
function connect(): Connection {
  const c = thisMachine()
  if (!c) throw new CliError(NOT_RUNNING, 3)
  return c
}

const json = (v: unknown) => print(JSON.stringify(v, null, 2))
const overSsh = () => !!process.env.SSH_CONNECTION

// ── the client's commands ───────────────────────────────────────────────────

async function withStatus(c: Connection, agents: Agent[]) {
  return Promise.all(agents.map(async (a) => ({ ...a, working: (await request<Thread>(c, `/api/threads/${a.mainThreadId}`)).status === 'running' })))
}

/** "running", or what it is doing about it */
function computerLine(s: ComputerStatus, health: ComputerHealth | null): string {
  if (s.state === 'running') return health?.summary ?? 'running'
  return s.detail ?? s.state
}

async function computerState(c: Connection) {
  const status = await request<ComputerStatus>(c, '/api/computer')
  const health = status.state === 'running' ? await request<ComputerHealth>(c, '/api/computer/health').catch(() => null) : null
  return { status, health }
}

async function assistants(o: { json?: boolean }) {
  const c = connect()
  const list = await withStatus(c, await request<Agent[]>(c, '/api/agents'))
  if (o.json) return json(list.map(({ id, name, slug, description, brain, model, working }) => ({ id, name, slug, description, brain, model, working })))
  if (!list.length) return print(`No assistants yet. Set up the first one with "${COMMAND} open".`)
  for (const a of list) print(`${bold(plain(a.name))}${a.working ? ' (working)' : ''}${a.description ? `  ${dim(plain(a.description))}` : ''}`)
}

async function computer(what: string | undefined, o: { json?: boolean }) {
  const c = connect()
  if (what === 'shell') return (await import('./shell')).shell(c)
  if (what !== undefined && what !== 'status') throw new CliError(`"${COMMAND} computer ${what}" isn’t a command. There is "status" and "shell".`, 2)
  const { status, health } = await computerState(c)
  if (o.json) return json({ state: status.state, detail: status.detail, setup: status.setup ?? null, health })
  print(plain(computerLine(status, health)))
  for (const d of health?.disks ?? []) if (d.warn) print(`${d.label}: only ${Math.round(d.freeBytes / 1e9)} GB free`)
}

async function ask(words: string[], o: { json?: boolean }) {
  const c = connect()
  const { ask: send, pickAssistant, Printer } = await import('./ask')
  const { readStdin } = await import('./terminal')
  const agents = await request<Agent[]>(c, '/api/agents')
  const piped = !process.stdin.isTTY
  const { agent, text } = pickAssistant(agents, words, piped)
  const input = piped ? await readStdin(text !== '') : ''
  const question = [text, input].filter(Boolean).join('\n\n')
  if (!question) throw new CliError(`Ask what? For example: ${COMMAND} ask "what’s on today?"`, 2)
  const stop = new AbortController()
  process.on('SIGINT', () => {
    // a second one doesn't wait for the assistant to stop
    if (stop.signal.aborted) process.exit(130)
    stop.abort()
  })
  const emit = o.json ? (e: unknown) => print(JSON.stringify(e)) : new Printer(c).emit
  const end = await send(c, agent, question, emit, stop.signal)
  emit(end)
  if (stop.signal.aborted) process.exitCode = 130
  else if (end.status !== 'done') process.exitCode = 1
}

/** There is no browser here, but the person has one where they are, and SSH can take it to igor. */
async function openOverSsh(c: Connection) {
  const s = await request<ServiceStatus>(c, '/api/service')
  if (s.publicUrl) return print(`igor is at ${s.publicUrl}`)
  const ports = [s.address, s.viewUrl].filter((u) => u !== null).map((u) => new URL(u).port)
  const { url } = await request<{ url: string }>(c, '/api/service/sign-in-link', { method: 'POST' })
  print(`igor only opens on ${plain(s.machine.name)} itself, and through this SSH connection if it was made with

  ssh ${ports.map((p) => `-L ${p}:localhost:${p}`).join(' ')} …

If it was, open this in your browser now. It works once, for a minute:

  ${url}

If not, connect again like that, and run "${COMMAND} open" there.`)
}

async function open(o: { browser?: boolean }) {
  const bundle = IS_APP ? appBundle() : null
  if (overSsh()) return openOverSsh(connect())
  const run = (args: string[]) =>
    new Promise<boolean>((resolve) =>
      spawn('/usr/bin/open', args, { stdio: 'ignore' })
        .on('error', () => resolve(false))
        .on('close', (code) => resolve(code === 0)),
    )
  // the app starts igor itself
  if (bundle && !o.browser) {
    if (!(await run(openApp(bundle)))) throw new CliError('The igor app couldn’t be opened.')
    return
  }
  if (IS_APP && !thisMachine()) await start({})
  await request(connect(), '/api/service/open-browser', { method: 'POST', body: {} })
  print('Opened igor in your browser.')
}

// ── this machine's igor ─────────────────────────────────────────────────────

/** the Mac app shows the end of the log when igor can't start */
const withLog = (s: service.LocalState) => ({ ...s, log: s.state === 'failing' ? service.logTail(40) : null })

async function status(o: { json?: boolean; brief?: boolean }) {
  const s = await service.state()
  if (s.state !== 'running' && !o.brief) process.exitCode = 3
  if (o.json) return json(withLog(s))
  if (!s.service) {
    if (s.state === 'starting') return print('igor is starting.')
    if (s.state === 'failing') return print(`igor can’t start. ${s.detail ?? ''}\n"${COMMAND} logs" has more.`)
    return print(NOT_RUNNING)
  }
  const { service: v } = s
  print(`igor is running${v.background ? '' : ' in a terminal'}: ${v.address}${v.publicUrl ? ` and ${v.publicUrl}` : ''}`)
  if (o.brief) return
  const c = connect()
  const row = (name: string, value: string) => print(`  ${name.padEnd(11)}${value}`)
  const [list, pc] = await Promise.all([request<Agent[]>(c, '/api/agents').then((a) => withStatus(c, a)), computerState(c)])
  row('Assistants', list.map((a) => `${plain(a.name)}${a.working ? ' (working)' : ''}`).join(', ') || 'none yet')
  row('Computer', plain(computerLine(pc.status, pc.health)))
  if (v.startsAtLogin !== null) row('At login', v.startsAtLogin ? 'starts by itself' : 'doesn’t start by itself')
  row('Version', `${v.version}${v.build ? ` (${v.build})` : ' from source'}`)
}

/** `if-needed` and `json` are for the Mac app, which starts igor when it is opened. */
async function start(o: { 'if-needed'?: boolean; json?: boolean }) {
  const before = await service.state()
  const now = await during('Starting igor…', () => service.start({ insist: !o['if-needed'], say: o.json ? undefined : note }))
  if (o.json) return json(now)
  const same = before.service?.pid === now.service?.pid
  print(`${same ? 'igor is running already' : 'igor is running in the background'}${now.service?.startsAtLogin ? ', and starts again when you log in' : ''}.`)
  if (!same && !now.service?.setUp) print(`Open it with "${COMMAND} open".`)
}

async function stop() {
  const before = await service.state()
  await during('Stopping igor and turning the assistants’ computer off…', service.stop)
  print(
    before.state === 'stopped'
      ? 'igor isn’t running.'
      : `igor is stopped, and the assistants’ computer is off.${before.service?.startsAtLogin ? ' It starts again when you log in, or with' : ' Start it with'} "${COMMAND} start".`,
  )
}

async function restart() {
  await during('Restarting igor…', service.restart)
  print('igor is running again.')
}

async function logs(o: { follow?: boolean; lines?: string }) {
  const lines = Number(o.lines ?? 100)
  if (!Number.isInteger(lines) || lines < 0) throw new CliError('-n takes a number of lines.', 2)
  if (!fs.existsSync(paths.log)) throw new CliError('igor hasn’t written anything yet.')
  const tail = service.logTail(lines)
  if (tail) print(tail)
  if (!o.follow) return
  let at = fs.statSync(paths.log).size
  for (;;) {
    await new Promise((r) => setTimeout(r, 300))
    const size = fs.statSync(paths.log, { throwIfNoEntry: false })?.size ?? 0
    // emptied (it had grown too big)
    if (size < at) at = 0
    if (size === at) continue
    const end = size
    await new Promise<void>((resolve, reject) =>
      fs
        .createReadStream(paths.log, { start: at, end: end - 1 })
        .on('data', (d) => process.stdout.write(d))
        .on('end', resolve)
        .on('error', reject),
    )
    at = end
  }
}

// ── reading the command line ────────────────────────────────────────────────

const flag = { type: 'boolean' } as const
const OPTIONS = {
  open: { browser: flag },
  ask: { json: flag },
  assistants: { json: flag },
  computer: { json: flag },
  start: { json: flag, 'if-needed': flag },
  stop: {},
  restart: {},
  status: { json: flag },
  logs: { follow: { type: 'boolean', short: 'f' }, lines: { type: 'string', short: 'n' } },
  backup: { to: { type: 'string' } },
  restore: { yes: { type: 'boolean', short: 'y' } },
  uninstall: { data: flag, yes: { type: 'boolean', short: 'y' } },
  version: {},
  help: {},
} as const
type Command = keyof typeof OPTIONS
const ALIASES: Record<string, Command> = { '--help': 'help', '-h': 'help', '--version': 'version', '-v': 'version' }

async function main(args: string[]) {
  if (!args.length) {
    await status({ brief: true })
    return print(`\n${HELP}`)
  }
  const name = (ALIASES[args[0]] ?? args[0]) as Command
  if (!Object.hasOwn(OPTIONS, name)) throw new CliError(`"${COMMAND} ${plain(args[0])}" isn’t a command. "${COMMAND} help" lists them.`, 2)
  let parsed
  try {
    parsed = parseArgs({ args: args.slice(1), options: { ...OPTIONS[name], help: { type: 'boolean', short: 'h' } }, allowPositionals: true })
  } catch (e) {
    throw new CliError(`${(e as Error).message.split('. ')[0]}. "${COMMAND} help" has the options.`, 2)
  }
  const values = parsed.values as Record<string, any>
  const words = parsed.positionals
  if (values.help) return print(HELP)
  const max = name === 'ask' ? Infinity : name === 'computer' || name === 'restore' ? 1 : 0
  if (words.length > max) throw new CliError(`"${COMMAND} ${name}" doesn’t take "${plain(words[max])}".`, 2)
  switch (name) {
    case 'open':
      return open(values)
    case 'ask':
      return ask(words, values)
    case 'assistants':
      return assistants(values)
    case 'computer':
      return computer(words[0], values)
    case 'start':
      return start(values)
    case 'stop':
      return stop()
    case 'restart':
      return restart()
    case 'status':
      return status(values)
    case 'logs':
      return logs(values)
    case 'backup':
      return (await import('./backup')).backup(connect(), values)
    case 'restore':
      return (await import('./backup')).restore(words[0], { yes: !!values.yes })
    case 'uninstall':
      return (await import('./uninstall')).uninstall({ data: !!values.data, yes: !!values.yes })
    case 'version':
      return print(`igor ${VERSION.version}${VERSION.build ? ` (${VERSION.build}, ${VERSION.commit})` : ' from source'}`)
    case 'help':
      return print(HELP)
  }
}

// `igor logs | head`: whoever reads has enough
for (const stream of [process.stdout, process.stderr]) stream.on('error', (e: NodeJS.ErrnoException) => (e.code === 'EPIPE' ? process.exit(0) : undefined))

main(process.argv.slice(2)).then(
  () => {
    // what is left open (a terminal that was asked something) isn't waited for
    process.stdout.write('', () => process.exit())
  },
  (e) => {
    const wantsJson = process.argv.includes('--json')
    if (e instanceof service.ServiceError) {
      const log = e.log ? service.logTail(20) : ''
      if (wantsJson) json(withLog({ state: 'failing', detail: e.message, service: null }))
      else note(`${e.message}${log ? `\n\n${dim(log, process.stderr)}\n\n"${COMMAND} logs" has more.` : ''}`)
      process.exit(1)
    }
    if (e instanceof NotRunningError) {
      note(e.message === 'igor isn’t running.' ? NOT_RUNNING : e.message)
      process.exit(3)
    }
    if (e instanceof CliError || e instanceof RequestError) {
      note(plain(e.message))
      process.exit(e instanceof CliError ? e.code : 1)
    }
    note(`Something went wrong: ${e instanceof Error ? e.message : e}`)
    if (process.env.IGOR_DEBUG) note(e?.stack)
    process.exit(1)
  },
)
