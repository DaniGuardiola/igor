// Proton Drive through Proton's official `proton-drive` CLI, called directly (one short process per call, JSON output).
// igor has its own copy of it (runtime/, kept up to date) and its own sign-in (sessions/), so neither a proton-drive in the
// Terminal nor its account has anything to do with igor's. Which of each is in use is in the saved values.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { FlowStopped, type ConnectFlow } from '@server/flow'
import { logger } from '@server/log'
import { ownerName } from '@server/owner'
import type { ToolContext } from '@server/tools/types'
import {
  broken,
  builtin,
  checkLocalFile,
  connectorDir,
  downloadDir,
  errMsg,
  fail,
  fetchWithTimeout,
  json,
  readValues,
  ready,
  signedOut,
  writeValues,
  type Health,
  type Linked,
  type NativeTool,
} from '@server/connectors/common'
import { childEnv, run, RunError, spawnGroup, stopChild, type RunResult } from '@server/connectors/proc'
import { getProgram, signedBy, type GetOptions, type Program } from '@server/connectors/programs'
import icon from './icon.svg' with { type: 'text' }
import manifest from './igor.json'

const log = logger('connectors')
const ID = 'drive'
const DAY = 24 * 60 * 60_000
const HOUR = 60 * 60_000
/** one command, what it may wait for its turn before that, and the look after it when it failed: under the 240 s a tool has */
const TIMEOUT = 180_000
const WAIT = 45_000
const LOOK = 10_000
/** uploads (up to 2 GB) and downloads */
const TRANSFER_TIMEOUT = 30 * 60_000
/** the program itself gives up after 10 minutes */
const SIGN_IN_TIMEOUT = 11 * 60_000

/** where the program comes from, and who has to have signed it (changed by tests only) */
export const proton = {
  releases: 'https://proton.me/download/drive/cli/version.json',
  signature: signedBy('2SB5Z68H26', 'proton-drive') as string | undefined,
}

const programs = () => path.join(connectorDir(ID), 'runtime')
const programFile = (name: string) => path.join(programs(), name)
const sessions = () => path.join(connectorDir(ID), 'sessions')
const sessionDir = (name: string) => path.join(sessions(), name)
const namesIn = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])

// ── running it ──
type Why = 'signed out' | 'unreachable' | 'outdated' | 'missing' | 'broken' | 'busy' | 'slow' | 'refused'

class DriveError extends Error {
  constructor(
    readonly why: Why,
    detail = '',
  ) {
    const messages: Record<Why, string> = {
      'signed out': `Proton Drive is signed out. Ask ${ownerName()} to sign in again on the Proton Drive page in igor.`,
      unreachable: "Proton can't be reached right now. Try again later.",
      outdated: 'Proton wants a newer version of its Drive app, which igor is looking for now. Try again in a few minutes.',
      missing: "igor is getting Proton's Drive app again. Try again in a few minutes.",
      broken: "Proton's Drive app doesn't start on this Mac.",
      busy: 'Proton Drive is busy with something else, probably a big file. Nothing was done; try again in a few minutes.',
      slow: "Proton Drive didn't finish in time. Look at what's there before trying again.",
      refused: `Proton Drive: ${detail || "that didn't work."}`,
    }
    super(messages[why])
  }
}

/** The same for the owner. */
function healthFor(e: unknown): Health {
  switch (e instanceof DriveError ? e.why : 'refused') {
    case 'signed out':
      return signedOut('Signed out of Proton.')
    case 'busy': // only somebody signed in takes that long
      return ready
    case 'unreachable':
    case 'slow':
      return broken('Can’t reach Proton right now.')
    case 'outdated':
      return broken('Getting a newer version of Proton’s Drive app.')
    case 'missing':
      return broken('Getting Proton’s Drive app again.')
    case 'broken':
      return broken('Proton’s Drive app doesn’t start on this Mac.')
    default:
      return broken('Proton Drive isn’t working right now.')
  }
}

function environment(dir: string) {
  // signing in always runs `open` with the page, also when the owner is elsewhere: igor shows the link instead
  const bin = path.join(connectorDir(ID), 'bin')
  if (!fs.existsSync(path.join(bin, 'open'))) {
    fs.mkdirSync(bin, { recursive: true, mode: 0o700 })
    fs.symlinkSync('/usr/bin/true', path.join(bin, 'open'))
  }
  return childEnv({
    PATH: `${bin}:/usr/bin:/bin`,
    PROTON_DRIVE_CACHE_DIR: dir,
    // not in the Keychain: every proton-drive of this Mac shares one entry there
    PROTON_DRIVE_CREDENTIALS_STORE: 'unsafe_file',
    PROTON_DRIVE_LOG_LEVEL: 'ERROR',
  })
}

/** its session file opens the whole account, and it doesn't care who can read it */
const PRIVATELY = ['-c', 'umask 077; exec "$0" "$@"']

/** Where a call goes: which copy of the program, with which sign-in. */
interface Where {
  program: string
  session: string
}

const start = (w: Where, args: string[], timeoutMs: number, signal?: AbortSignal) =>
  run('/bin/sh', [...PRIVATELY, programFile(w.program), ...args], { timeoutMs, signal, env: environment(sessionDir(w.session)), cwd: connectorDir(ID) })

const SIGNED_IN = ['filesystem', 'list', '-j', '/']
const ACCOUNT = ['filesystem', 'info', '-j', '/my-files']

/** how it says that there's no internet */
const UNREACHABLE =
  /Unable to connect|ConnectionRefused|ConnectionClosed|FailedToOpenSocket|socket connection was closed|\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH)\b/

/** One command; what went wrong is found out by looking whether it's still signed in, not from what it says. */
async function call(w: Where, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<string> {
  let r: RunResult
  let now: RunResult
  try {
    r = now = await start(w, args, timeoutMs, signal)
    if (r.code !== 0 && args !== SIGNED_IN) now = await start(w, SIGNED_IN, LOOK, signal)
  } catch (e) {
    if (e instanceof RunError && e.kind === 'timeout') throw new DriveError('slow')
    throw e instanceof RunError && e.kind === 'aborted' ? new Error('Stopped.') : e
  }
  const out = r.stdout.trim()
  // the program says it when Proton would like a newer one, also when all went well
  if (/^Update (required|needed|recommended)/m.test(r.stderr)) renewAfter(HOUR)
  if (r.code === 0) {
    // it reports some errors on stdout with exit 0
    if (/^(Path ".*" not supported|Error:|Node not found)/i.test(out)) throw new DriveError('refused', out.split('\n')[0])
    return out
  }
  // killed, or the shell couldn't start it
  if (r.code === null || r.code === 126 || r.code === 127) throw new DriveError('broken')
  if (now.code !== 0 && (/login first/i.test(now.stderr) || !fs.existsSync(path.join(sessionDir(w.session), 'auth-session.json')))) throw new DriveError('signed out')
  const all = `${r.stderr}\n${out}`
  if (/^Update (required|needed)/m.test(all)) throw new DriveError('outdated')
  if (UNREACHABLE.test(all)) throw new DriveError('unreachable')
  renewAfter(HOUR)
  // with a crash there's only a line of === on stderr, and the rest is on stdout
  const said = r.stderr.split('\n').filter((l) => l.trim() && !/^(=+$|Update )/.test(l))
  throw new DriveError('refused', said.slice(-3).join(' ') || /^.*\b(?:\w*Error|error): (.+)$/m.exec(out)?.[1])
}

// ── one at a time ──
// Two at once can sign igor out: both renew the sign-in with the same one-time key, and the one that comes too late throws
// the saved sign-in away.
interface Line {
  session: string
  tail: Promise<unknown>
  /** that sign-in isn't used any more */
  over: AbortController
}
let line: Line | null = null

/** the sign-in in use, or null: there is none */
function current(): (Where & { line: Line }) | null {
  const { session, program } = readValues(ID) ?? {}
  if (!session || !program) return null
  if (line?.session !== session) line = { session, tail: Promise.resolve(), over: new AbortController() }
  return { session, program, line }
}

async function inTurn<T>(l: Line, waitMs: number, signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  const before = l.tail
  let leave!: () => void
  const mine = new Promise<void>((r) => (leave = r))
  l.tail = before.then(() => mine)
  try {
    const waited = new AbortController()
    const late = pause(waitMs, true, { signal: AbortSignal.any([signal, waited.signal]) }).catch(() => waited.signal.aborted)
    const busy = await Promise.race([before.then(() => false), late])
    waited.abort()
    if (signal.aborted) throw new Error('Stopped.')
    if (busy) throw new DriveError('busy')
    return await fn()
  } finally {
    leave()
  }
}

/** when a damaged program was last replaced: once a day is enough to see that it doesn't help */
let replaced = 0

async function cli(args: string[], o: { signal?: AbortSignal; timeoutMs?: number; waitMs?: number } = {}): Promise<string> {
  const c = current()
  if (!c) throw new DriveError('signed out')
  const signal = o.signal ? AbortSignal.any([c.line.over.signal, o.signal]) : c.line.over.signal
  return inTurn(c.line, o.waitMs ?? WAIT, signal, async () => {
    // it may have been renewed meanwhile
    const program = readValues(ID)?.program ?? c.program
    if (!fs.existsSync(programFile(program))) {
      renewAfter(0)
      throw new DriveError('missing')
    }
    try {
      const out = await call({ program, session: c.session }, args, o.timeoutMs ?? TIMEOUT, signal)
      renewAfter(DAY)
      return out
    } catch (e) {
      if (!(e instanceof DriveError && e.why === 'broken') || Date.now() - replaced < DAY) throw e
      // a damaged copy: another one may do
      replaced = Date.now()
      log.warn('drive: its program doesn’t start; getting it again')
      fs.rmSync(programFile(program), { force: true })
      renewAfter(0)
      throw new DriveError('missing')
    }
  })
}

// ── igor's copy of the program ──
interface Releases {
  Releases?: { CategoryName?: string; Files?: { Url?: string; Sha512CheckSum?: string; Platform?: string }[] }[]
}

async function newest(signal?: AbortSignal): Promise<Program> {
  const res = await fetchWithTimeout(proton.releases, { timeoutMs: 15_000, what: 'Proton', signal, redirect: 'follow' })
  const list = (await res.json().catch(() => null)) as Releases | null
  const platform = process.arch === 'arm64' ? 'macos/arm64' : 'macos/x64'
  const file = list?.Releases?.find((r) => r.CategoryName === 'Stable')?.Files?.find((f) => f.Platform === platform)
  if (!file?.Url || !/^[0-9a-f]{128}$/i.test(file.Sha512CheckSum ?? '')) throw new Error('Proton’s Drive app can’t be downloaded right now. Try again later.')
  return { name: 'Proton’s Drive app', from: 'Proton', url: file.Url, sha: { algorithm: 'sha512', hash: file.Sha512CheckSum! }, signature: proton.signature }
}

let getting: { stop(): void; done: Promise<unknown> } | null = null

/** The newest program, downloaded if need be. Without Proton's server the one that's there will do. */
async function latest(o: GetOptions = {}): Promise<string> {
  const here = [readValues(ID)?.program, ...namesIn(programs()).filter((n) => !n.endsWith('.part'))].find((n) => n && fs.existsSync(programFile(n)))
  try {
    const p = await newest(o.signal)
    // named after what's in it: one that has its name was checked
    const name = `proton-drive-${p.sha.hash.slice(0, 16).toLowerCase()}`
    // two would write into one file; the later one goes on where the other got to
    while (getting) {
      getting.stop()
      await getting.done
    }
    if (fs.existsSync(programFile(name))) return name
    o.progress?.(0)
    const stop = new AbortController()
    const got = getProgram(p, programFile(name), { ...o, signal: o.signal ? AbortSignal.any([o.signal, stop.signal]) : stop.signal })
    getting = { stop: () => stop.abort(), done: got.catch(() => {}) }
    try {
      await got
    } finally {
      getting = null
    }
    return name
  } catch (e) {
    if (!here || o.signal?.aborted) throw e
    log.debug('drive: no newer program', errMsg(e))
    return here
  }
}

let looked = 0
let renewing = false

/** Proton ends old versions when it has to, so igor's copy follows theirs, quietly, while it's in use. */
function renewAfter(ms: number) {
  if (renewing || connecting.size || Date.now() - looked < ms) return
  looked = Date.now()
  renewing = true
  void renew()
    .catch((e) => log.warn(`drive: renewing its program failed: ${errMsg(e)}`))
    .finally(() => (renewing = false))
}

async function renew() {
  const c = current()
  if (!c) return
  const program = await latest({ signal: c.line.over.signal })
  if (program === c.program) return
  await inTurn(c.line, TRANSFER_TIMEOUT, c.line.over.signal, async () => {
    const r = await start({ program, session: c.session }, SIGNED_IN, LOOK, c.line.over.signal)
    // the one in use stays until the new one gets along with the sign-in; that's asked again tomorrow
    if (r.code !== 0 && fs.existsSync(programFile(c.program))) return log.warn('drive: the new program doesn’t take the sign-in; staying with the old one')
    const values = readValues(ID)
    if (values?.session !== c.session) return
    writeValues(ID, { ...values, program })
    log.info('drive: its program was renewed')
    await tidy()
  })
}

// ── signing in and out ──
/** names of sign-ins being made */
const connecting = new Set<string>()

const nameOf = (n: Node): string | null => n.ownedBy?.email || (n.keyAuthor?.ok && n.keyAuthor.value) || null

async function connect(flow: ConnectFlow): Promise<Linked & { values: Record<string, string> }> {
  const w: Where = { session: randomUUID(), program: '' }
  connecting.add(w.session)
  try {
    looked = Date.now()
    w.program = await latest({ signal: flow.signal, progress: (part) => flow.working('Getting Proton’s Drive app', part) })
    // apart from the sign-in in use, which goes on until this one works
    fs.mkdirSync(sessionDir(w.session), { recursive: true, mode: 0o700 })
    await signIn(w, flow)
    flow.working('Checking')
    const account = await whose(w, flow.signal)
    if (flow.signal.aborted) throw new FlowStopped()
    return { account, values: { ...w } }
  } catch (e) {
    fs.rmSync(sessionDir(w.session), { recursive: true, force: true })
    if (flow.signal.aborted) throw new FlowStopped()
    if (!(e instanceof DriveError)) throw e
    if (e.why === 'broken') fs.rmSync(programFile(w.program), { force: true }) // the next try gets it again
    throw new Error(e.why === 'signed out' ? 'The sign-in didn’t finish. Try again.' : healthFor(e).detail!)
  } finally {
    connecting.delete(w.session)
  }
}

/** Shows the link it prints and waits until Proton has heard from the owner; from any device. The link has a key in it: never logged. */
async function signIn(w: Where, flow: ConnectFlow) {
  if (flow.signal.aborted) throw new FlowStopped()
  const child = spawnGroup('/bin/sh', [...PRIVATELY, programFile(w.program), 'auth', 'login', '-j'], {
    env: environment(sessionDir(w.session)),
    cwd: connectorDir(ID),
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  let err = ''
  let late = false
  let shown = false
  const stop = () => void stopChild(child)
  const timer = setTimeout(() => {
    late = true
    stop()
  }, SIGN_IN_TIMEOUT)
  flow.signal.addEventListener('abort', stop, { once: true })
  child.stderr!.on('data', (b: Buffer) => (err = (err + b).slice(-8_000)))
  child.stdout!.on('data', (b: Buffer) => {
    if (shown || flow.signal.aborted) return
    out = (out + b).slice(-8_000)
    const url = /"signInUrl"\s*:\s*("https:[^"]+")/.exec(out)?.[1]
    if (!url) return
    shown = true
    out = ''
    flow.you({ title: 'Sign in to Proton', action: { label: 'Open Proton', url: JSON.parse(url) } })
  })
  const code = await new Promise<number | null>((resolve, reject) => child.once('error', reject).once('close', resolve)).finally(() => {
    clearTimeout(timer)
    flow.signal.removeEventListener('abort', stop)
  })
  if (flow.signal.aborted) throw new FlowStopped()
  // it can have signed in and then stumbled over something else: whose() finds out
  if (code === 0 || fs.existsSync(path.join(sessionDir(w.session), 'auth-session.json'))) return
  log.warn(`drive: signing in ended with ${code}`)
  if (late || /timed out/i.test(err)) throw new Error('The sign-in ran out of time. Try again.')
  if (UNREACHABLE.test(`${err}\n${out}`)) throw new DriveError('unreachable')
  if (/\b429\b/.test(err)) throw new Error('That was too often for Proton. Try again later.')
  throw new DriveError(code === null || code === 126 || code === 127 ? 'broken' : 'signed out')
}

/** Makes sure Proton takes the new sign-in, and whose it is. A hiccup now would cost the owner the whole sign-in. */
async function whose(w: Where, signal: AbortSignal): Promise<string | null> {
  for (let tries = 3; ; tries--) {
    try {
      return nameOf(JSON.parse(await call(w, ACCOUNT, 60_000, signal)))
    } catch (e) {
      if (signal.aborted || tries === 1 || (e instanceof DriveError && (e.why === 'signed out' || e.why === 'broken'))) throw e
      await pause(2_000, undefined, { signal })
    }
  }
}

/** whatever still runs with it stops */
async function end(l: Line | null) {
  l?.over.abort()
  if (line === l) line = null
  await l?.tail
}

async function forget(session: string, program: string | undefined) {
  // it says nothing to Proton and may want the internet for it: removing the folder is what counts
  if (program && fs.existsSync(programFile(program))) await start({ program, session }, ['auth', 'logout'], 5_000).catch(() => {})
  fs.rmSync(sessionDir(session), { recursive: true, force: true })
}

/** Sign-ins and programs that were replaced, or left over from an igor that crashed. */
async function tidy() {
  const { program } = readValues(ID) ?? {}
  // looked up each time: somebody may have just connected
  for (const s of namesIn(sessions())) if (s !== readValues(ID)?.session && !connecting.has(s)) await forget(s, program)
  // without a sign-in the program stays: connecting again doesn't have to wait for it
  if (program && !connecting.size && !getting) for (const p of namesIn(programs())) if (p !== program) fs.rmSync(programFile(p), { force: true })
}

// ── tools ──
interface Node {
  name?: { ok: boolean; value?: string }
  type?: string
  mediaType?: string
  totalStorageSize?: number
  modificationTime?: string
  creationTime?: string
  isShared?: boolean
  isSharedByUrl?: boolean
  ownedBy?: { email?: string | null }
  keyAuthor?: { ok: boolean; value?: string }
}

interface Member {
  inviteeEmail: string
  role: string
}

/** who has access to a file or folder */
interface Shared {
  members?: Member[]
  protonInvitations?: Member[]
  nonProtonInvitations?: Member[]
  urlAccess?: { url?: string; role?: string; expirationTime?: string }
}

export function summarize(n: Node) {
  return {
    name: n.name?.ok ? n.name.value : '(name not readable)',
    type: n.type,
    ...(n.type === 'file' ? { size: n.totalStorageSize, mime: n.mediaType } : {}),
    modified: n.modificationTime,
    ...(n.isShared || n.isSharedByUrl ? { shared: true } : {}),
  }
}

const remote = (p: unknown, what = 'path') => {
  if (typeof p !== 'string' || !p.startsWith('/')) throw new Error(`${what} must be a Drive path starting with /my-files (got ${JSON.stringify(p)}).`)
  return p
}
const remotes = (v: unknown, what = 'paths') => {
  const list = Array.isArray(v) ? v : [v]
  if (!list.length) throw new Error(`Pass at least one path in ${what}.`)
  return list.map((p) => remote(p, what))
}

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[], fn: (a: any, ctx: ToolContext) => Promise<unknown>, timeoutMs?: number): NativeTool {
  return {
    name,
    ...(timeoutMs ? { timeoutMs } : {}),
    description,
    inputSchema: { type: 'object', properties, required, additionalProperties: false },
    async run(args, ctx) {
      try {
        const r = await fn(args ?? {}, ctx)
        if (typeof r === 'string') return { content: [{ type: 'text', text: r }] }
        if (r && typeof r === 'object' && 'content' in (r as object)) return r as any
        return json(r)
      } catch (e) {
        return fail(errMsg(e))
      }
    },
  }
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]))
}

export const driveTools = (): NativeTool[] => [
  tool(
    'list',
    'List a Drive folder (start with /my-files; go into subfolders instead of listing everything). Escape "/" inside a name with a backslash.',
    { path: { type: 'string', description: 'e.g. /my-files/docs' } },
    [],
    async (a, ctx) => {
      const p = a.path ? remote(a.path) : '/my-files'
      const nodes = JSON.parse((await cli(['filesystem', 'list', '-j', p], { signal: ctx.signal })) || '[]') as Node[]
      const items = nodes.map(summarize).sort((x, y) => (x.type === y.type ? String(x.name).localeCompare(String(y.name)) : x.type === 'folder' ? -1 : 1))
      return { path: p, count: items.length, items: items.slice(0, 300), ...(items.length > 300 ? { note: `Showing 300 of ${items.length}.` } : {}) }
    },
  ),
  tool('info', 'Details of one Drive file or folder.', { path: { type: 'string' } }, ['path'], async (a, ctx) =>
    summarize(JSON.parse(await cli(['filesystem', 'info', '-j', remote(a.path)], { signal: ctx.signal }))),
  ),
  tool(
    'download',
    "Download a Drive file (or folder) to igor's files folder and return the local path(s). Short text files are included and images shown. Proton Docs/Sheets can't be downloaded. Use the path to attach it to an email or message.",
    { path: { type: 'string' } },
    ['path'],
    async (a, ctx) => {
      const dir = downloadDir(ID)
      await cli(['filesystem', 'download', '-f', 'rename', '-d', 'merge', remote(a.path), dir], { signal: ctx.signal, timeoutMs: TRANSFER_TIMEOUT })
      const files = walk(dir)
      if (!files.length) return "Nothing was downloaded (Proton Docs and Sheets can't be downloaded; open them in Proton Drive)."
      const content: any[] = [{ type: 'text', text: JSON.stringify({ files: files.slice(0, 100).map((f) => ({ path: f, size: fs.statSync(f).size })) }) }]
      if (files.length === 1) {
        const f = files[0]
        const size = fs.statSync(f).size
        const ext = path.extname(f).toLowerCase()
        const images: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
        if (images[ext] && size <= 3_500_000) content.push({ type: 'image', data: fs.readFileSync(f).toString('base64'), mimeType: images[ext] })
        else if (['.txt', '.md', '.csv', '.json', '.xml', '.html', '.ics', '.vcf', '.log', '.yaml', '.yml'].includes(ext) && size <= 200_000)
          content.push({ type: 'text', text: fs.readFileSync(f, 'utf8').slice(0, 50_000) })
      }
      return { content }
    },
    TRANSFER_TIMEOUT + WAIT + LOOK,
  ),
  tool(
    'upload',
    "Upload local files (from igor's files folder or a temp folder) into a Drive folder. Look at the target folder first and name files like the ones already there. onConflict: rename (default), new_revision (replace content, keeps history) or skip.",
    {
      files: { type: 'array', items: { type: 'string' }, description: 'absolute local paths' },
      folder: { type: 'string', description: 'Drive folder, e.g. /my-files/docs' },
      onConflict: { type: 'string', enum: ['rename', 'new_revision', 'skip'] },
    },
    ['files', 'folder'],
    async (a, ctx) => {
      const local = (Array.isArray(a.files) ? a.files : [a.files]).map((p: unknown) => checkLocalFile(p, 2_000_000_000))
      const strategy = a.onConflict === 'new_revision' ? 'create-new-revision' : a.onConflict === 'skip' ? 'skip' : 'rename'
      await cli(['filesystem', 'upload', '-f', strategy, '-d', 'merge', ...local, remote(a.folder, 'folder')], { signal: ctx.signal, timeoutMs: TRANSFER_TIMEOUT })
      return `Uploaded ${local.length} file${local.length === 1 ? '' : 's'} to ${a.folder}.`
    },
    TRANSFER_TIMEOUT + WAIT + LOOK,
  ),
  tool('create_folder', 'Create a folder inside a Drive folder.', { parent: { type: 'string' }, name: { type: 'string' } }, ['parent', 'name'], async (a, ctx) => {
    await cli(['filesystem', 'create-folder', remote(a.parent, 'parent'), String(a.name)], { signal: ctx.signal })
    return `Created ${a.parent.replace(/\/$/, '')}/${a.name}.`
  }),
  tool('rename', 'Rename a Drive file or folder (newName is just the name, not a path).', { path: { type: 'string' }, newName: { type: 'string' } }, ['path', 'newName'], async (a, ctx) => {
    await cli(['filesystem', 'rename', remote(a.path), String(a.newName)], { signal: ctx.signal })
    return `Renamed to ${a.newName}.`
  }),
  tool('move', 'Move Drive files/folders into another folder.', { paths: { type: 'array', items: { type: 'string' } }, folder: { type: 'string' } }, ['paths', 'folder'], async (a, ctx) => {
    const ps = remotes(a.paths)
    await cli(['filesystem', 'move', ...ps, remote(a.folder, 'folder')], { signal: ctx.signal })
    return `Moved ${ps.length} item${ps.length === 1 ? '' : 's'} to ${a.folder}.`
  }),
  tool('copy', 'Copy Drive files/folders into another folder.', { paths: { type: 'array', items: { type: 'string' } }, folder: { type: 'string' } }, ['paths', 'folder'], async (a, ctx) => {
    const ps = remotes(a.paths)
    await cli(['filesystem', 'copy', ...ps, remote(a.folder, 'folder')], { signal: ctx.signal })
    return `Copied ${ps.length} item${ps.length === 1 ? '' : 's'} to ${a.folder}.`
  }),
  tool('trash', 'Move Drive files/folders to the trash (reversible with drive_restore).', { paths: { type: 'array', items: { type: 'string' } } }, ['paths'], async (a, ctx) => {
    const ps = remotes(a.paths)
    await cli(['filesystem', 'trash', ...ps], { signal: ctx.signal })
    return `Moved ${ps.length} item${ps.length === 1 ? '' : 's'} to the trash.`
  }),
  tool('restore', 'Restore trashed Drive items.', { paths: { type: 'array', items: { type: 'string' } } }, ['paths'], async (a, ctx) => {
    const ps = remotes(a.paths)
    await cli(['filesystem', 'restore', ...ps], { signal: ctx.signal })
    return `Restored ${ps.length} item${ps.length === 1 ? '' : 's'}.`
  }),
  tool(
    'share',
    'Give people access to a Drive file or folder: Proton emails them an invitation. role: viewer (default), editor, or admin, who can share it further. For somebody who has access already it changes the role. People without a Proton account have to make one to open it; for them drive_share_link is easier.',
    {
      path: { type: 'string' },
      people: { type: 'array', items: { type: 'string' }, description: 'email addresses' },
      role: { type: 'string', enum: ['viewer', 'editor', 'admin'] },
      message: { type: 'string', description: 'goes into the invitation, not encrypted' },
    },
    ['path', 'people'],
    async (a, ctx) => {
      const path = remote(a.path)
      const people = [a.people].flat().map(String)
      const wrong = people.filter((p) => !/^[^\s@]+@[^\s@]+$/.test(p))
      if (wrong.length || !people.length) throw new Error(`people has to be email addresses${wrong.length ? `, not ${wrong.join(', ')}` : ''}.`)
      const args = [...people.map((p) => `--user=${p}`), `--role=${a.role ?? 'viewer'}`, ...(a.message ? [`--message=${a.message}`] : [])]
      const r = JSON.parse(await cli(['sharing', 'invite', '-j', ...args, path], { signal: ctx.signal })) as Shared
      const list = (who: Member[] = []) => who.map((m) => ({ email: m.inviteeEmail, role: m.role }))
      return { path, members: list(r.members), invited: list(r.protonInvitations), invitedWithoutProton: list(r.nonProtonInvitations) }
    },
  ),
  tool(
    'share_link',
    'Make a link to a Drive file or folder that anybody who has it can open, without an account. If there is one already it gets this role, password and end: leaving out password or expires removes them.',
    {
      path: { type: 'string' },
      role: { type: 'string', enum: ['viewer', 'editor'], description: 'default viewer' },
      password: { type: 'string', description: 'asked when it’s opened; send it separately' },
      expires: { type: 'string', description: 'YYYY-MM-DD, the day it stops working' },
    },
    ['path'],
    async (a, ctx) => {
      const path = remote(a.path)
      if (a.expires && !/^\d{4}-\d{2}-\d{2}$/.test(a.expires)) throw new Error('expires must be a date like 2026-12-31.')
      const args = [`--role=${a.role ?? 'viewer'}`, ...(a.password ? [`--password=${a.password}`] : []), ...(a.expires ? [`--expiration=${a.expires}`] : [])]
      const { urlAccess } = JSON.parse(await cli(['sharing', 'set-url', '-j', ...args, path], { signal: ctx.signal })) as Shared
      if (!urlAccess?.url) throw new Error('Proton made no link.')
      return { url: urlAccess.url, role: urlAccess.role, ...(a.password ? { password: 'needed' } : {}), expires: urlAccess.expirationTime }
    },
  ),
]

export const drive = builtin(manifest, icon, {
  connect,
  async disconnect() {
    const { session, program } = readValues(ID) ?? {}
    getting?.stop()
    await end(line)
    if (session) await forget(session, program)
  },
  async reset() {
    if (line && line.session !== readValues(ID)?.session) await end(line)
    await tidy()
  },
  async health() {
    try {
      await cli(SIGNED_IN, { timeoutMs: LOOK, waitMs: 2_000 })
      return ready
    } catch (e) {
      return healthFor(e)
    }
  },
  async deepCheck() {
    try {
      const account = nameOf(JSON.parse(await cli(ACCOUNT, { timeoutMs: 30_000, waitMs: 10_000 })))
      return account ? { ...ready, linked: { account } } : ready
    } catch (e) {
      return healthFor(e)
    }
  },
  native: { tools: driveTools },
})
