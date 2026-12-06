// igor in the background on a Mac: a launchd agent of the person's own. The only file that knows launchd.
//
// A plain agent, not one registered through the app (SMAppService): the app, the `igor` command and a checkout
// all use this same one, it works over SSH and with any signature, and it goes on when the app is replaced.
// macOS shows it as "igor" in Login Items because the plist names the app it belongs to.
//
// Its plist is in ~/Library/LaunchAgents when igor starts at login, else in igor's home: that is the whole
// difference, launchd runs it from either. The job is loaded only while igor should run: a server that ends
// with 0 was stopped and stays so, any other end is a crash (or a restart, EXIT_RESTART) and it starts again.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { HOME, paths, settings } from '../server/config'
import { appBundle, bundleId, serverCommand, type ServerCommand } from './install'

/**
 * The home this user has in macOS, whatever HOME says: launchd gives its jobs this one.
 * (On Node that is os.userInfo().homedir; on Bun it follows HOME, so igor asks the same place itself.)
 */
export function accountHome(): string {
  try {
    // name:password:uid:gid:class:change:expire:full name:home:shell
    const home = execFileSync('/usr/bin/id', ['-P'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim()
      .split(':')
      .at(-2)
    if (home?.startsWith('/')) return home
  } catch {} // not a Mac
  return os.userInfo().homedir
}
const ACCOUNT_HOME = accountHome()

/** Another home is another igor: a test, or a second one, never gets in the way of the person's. */
export function labelFor(home: string, userHome = ACCOUNT_HOME): string {
  const real = path.resolve(home)
  return real === path.join(userHome, '.igor') ? 'boo.igor.server' : `boo.igor.server.${createHash('sha256').update(real).digest('hex').slice(0, 8)}`
}

export const LABEL = labelFor(paths.home)
const uid = process.getuid?.() ?? 0
/** with somebody logged in at the screen, and over SSH on a Mac where nobody is */
const DOMAINS = [`gui/${uid}`, `user/${uid}`]

const atLoginFile = path.join(HOME, 'Library/LaunchAgents', `${LABEL}.plist`)
const otherFile = path.join(paths.home, `${LABEL}.plist`)

export interface Job {
  domain: string
  /** null: it isn't running (stopped, or it just died and launchd waits a moment) */
  pid: number | null
  /** how it last ended, in launchd's words; null = it never did, or well */
  lastFailure: string | null
}

function launchctl(...args: string[]): { ok: boolean; out: string } {
  try {
    return { ok: true, out: execFileSync('/bin/launchctl', args, { encoding: 'utf8', timeout: 90_000, stdio: ['ignore', 'pipe', 'pipe'] }) }
  } catch (e: any) {
    return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() || String(e.message) }
  }
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function buildPlist(o: ServerCommand & { label: string; log: string; background: boolean; bundleId: string | null }): string {
  const str = (s: string) => `<string>${xml(s)}</string>`
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(o.label)}
${o.bundleId ? `  <key>AssociatedBundleIdentifiers</key>${str(o.bundleId)}\n` : ''}  <key>ProgramArguments</key>
  <array>
    ${o.argv.map(str).join('\n    ')}
  </array>
  <key>WorkingDirectory</key>${str(o.cwd)}
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(o.env)
  .map(([k, v]) => `    <key>${xml(k)}</key>${str(v)}`)
  .join('\n')}
  </dict>
${o.background ? `  <key>LimitLoadToSessionType</key>${str('Background')}\n` : ''}  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key><false/>
  </dict>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>ExitTimeOut</key><integer>25</integer>
  <key>ProcessType</key>${str('Interactive')}
  <key>StandardOutPath</key>${str(o.log)}
  <key>StandardErrorPath</key>${str(o.log)}
</dict>
</plist>
`
}

const sessionDomain = () => (launchctl('print', DOMAINS[0]).ok ? DOMAINS[0] : DOMAINS[1])

/** the job as this igor would have it */
export function definition(domain = find()?.domain ?? sessionDomain()): string {
  const bundle = appBundle()
  const command = serverCommand()
  // launchd gives the person's own HOME; tests have another
  if (HOME !== ACCOUNT_HOME) command.env.HOME = HOME
  return buildPlist({ ...command, label: LABEL, log: paths.log, background: domain === DOMAINS[1], bundleId: bundle && bundleId(bundle) })
}

/** The plist there is, if any. */
export function saved(): string | null {
  for (const file of [atLoginFile, otherFile]) {
    try {
      return fs.readFileSync(file, 'utf8')
    } catch {}
  }
  return null
}

/** The folder of the igor a plist starts. */
export function folderOf(plist: string): string | null {
  const value = (key: string) => new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(plist)?.[1]
  const dir = value('IGOR_RESOURCES') ?? value('WorkingDirectory')
  return dir?.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') ?? null
}

/** Put the plist where it belongs (see the top); launchd reads it there at the next login. */
export function save(text = saved() ?? definition()) {
  const [file, notFile] = settings().startAtLogin ? [atLoginFile, otherFile] : [otherFile, atLoginFile]
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let before: string | null = null
  try {
    before = fs.readFileSync(file, 'utf8')
  } catch {}
  if (before !== text) fs.writeFileSync(file, text, { mode: 0o644 })
  fs.rmSync(notFile, { force: true })
  return file
}

export function forget() {
  for (const file of [atLoginFile, otherFile]) fs.rmSync(file, { force: true })
}

/** files that say igor runs in the background, for `igor uninstall` */
export const files = () => [atLoginFile, otherFile].filter((f) => fs.existsSync(f))

export function parseJob(domain: string, printed: string): Job {
  const field = (name: string) => new RegExp(`^\\t${name} = (.+)$`, 'm').exec(printed)?.[1]?.trim() ?? null
  const exit = field('last exit code')
  const signal = field('last terminating signal')
  return { domain, pid: Number(field('pid')) || null, lastFailure: signal ?? (exit && /^[1-9]/.test(exit) ? `code ${exit}` : null) }
}

export function find(): Job | null {
  for (const domain of DOMAINS) {
    const r = launchctl('print', `${domain}/${LABEL}`)
    if (r.ok) return parseJob(domain, r.out)
  }
  return null
}

/** Start the job from the saved plist. Null when it worked, else launchd's reason. */
export function load(): string | null {
  fs.mkdirSync(paths.logs, { recursive: true, mode: 0o700 })
  const domain = sessionDomain()
  // launchd remembers a job somebody turned off
  launchctl('enable', `${domain}/${LABEL}`)
  const r = launchctl('bootstrap', domain, save())
  return r.ok || find() ? null : r.out
}

/** Start a loaded job that isn't running, or (`again`) end the one that is and start it again. */
export function run(again = false) {
  const job = find()
  if (job) launchctl('kickstart', ...(again ? ['-k'] : []), `${job.domain}/${LABEL}`)
}

/** Take the job away; a server that still runs is ended (asked first, after a while not any more). */
export function unload() {
  const job = find()
  if (job) launchctl('bootout', `${job.domain}/${LABEL}`)
}
