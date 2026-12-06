// Runs igor as a macOS launchd agent (boo.igor.server): starts at login, restarts if it dies.
//
//   pnpm service install    write the plist and start it
//   pnpm service uninstall  stop it and remove the plist
//   pnpm service restart    restart it (after pulling or building)
//   pnpm service status     is it installed, running and answering?
//   pnpm service plist      print the plist without installing
//
// It runs the checkout this script lives in, with the Node binary that runs this script.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { paths, settings } from '../src/server/config'
import { answering, localUrl, waitAnswering } from '../src/server/open'

export const LABEL = 'boo.igor.server'

const HOME = os.homedir()
const REPO = path.resolve(import.meta.dirname, '..')
const LOG = path.join(paths.logs, 'server.log')
const PLIST = path.join(HOME, 'Library/LaunchAgents', `${LABEL}.plist`)

export interface PlistOptions {
  node: string
  repo: string
  home: string
  log: string
  /** only set when igor's home isn't the default ~/.igor */
  igorHome?: string
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function buildPlist(o: PlistOptions): string {
  const pathVar = [
    path.dirname(o.node),
    path.join(o.home, '.local/bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ].join(':')
  const env: Record<string, string> = { PATH: pathVar, LANG: 'en_US.UTF-8', NODE_ENV: 'production' }
  if (o.igorHome) env.IGOR_HOME = o.igorHome
  const str = (s: string) => `<string>${xml(s)}</string>`
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(LABEL)}
  <key>ProgramArguments</key>
  <array>
    ${[o.node, '--import', 'tsx', path.join(o.repo, 'src/server/main.ts')].map(str).join('\n    ')}
  </array>
  <key>WorkingDirectory</key>${str(o.repo)}
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env)
  .map(([k, v]) => `    <key>${xml(k)}</key>${str(v)}`)
  .join('\n')}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ExitTimeOut</key><integer>30</integer>
  <key>StandardOutPath</key>${str(o.log)}
  <key>StandardErrorPath</key>${str(o.log)}
</dict>
</plist>
`
}

const domain = () => `gui/${process.getuid?.() ?? 501}`

function launchctl(args: string[], opts: { quiet?: boolean } = {}): { ok: boolean; out: string } {
  try {
    const out = execFileSync('launchctl', args, { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'] })
    return { ok: true, out }
  } catch (e: any) {
    const out = `${e.stdout ?? ''}${e.stderr ?? ''}`.trim()
    if (!opts.quiet) console.error(`launchctl ${args.join(' ')} failed: ${out || e.message}`)
    return { ok: false, out }
  }
}

const isLoaded = (label = LABEL) => launchctl(['print', `${domain()}/${label}`], { quiet: true }).ok

/**
 * Where a Node binary will still be after an update, if that can be known: Homebrew deletes a version's
 * folder when it upgrades, but <prefix>/opt/<formula> always points to the current one.
 */
export function lastingNode(real: string): string {
  const m = real.match(/^(.*)\/Cellar\/(node(?:@\d+)?)\/[^/]+\/bin\/node$/)
  return m ? `${m[1]}/opt/${m[2]}/bin/node` : real
}

/** Node 24+, resolved through version-manager shims (fnm's per-shell paths disappear) */
function nodeBinary(): string {
  const major = Number(process.versions.node.split('.')[0])
  if (major < 24) throw new Error(`igor needs Node 24 or newer; this is ${process.versions.node}.`)
  const real = fs.realpathSync(process.execPath)
  const lasting = lastingNode(real)
  return fs.existsSync(lasting) ? lasting : real
}

async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (check()) return true
    await new Promise((r) => setTimeout(r, 300))
  }
  return check()
}

/** keep the log from growing forever: one previous file, rotated on install/restart */
function rotateLog() {
  try {
    if (fs.statSync(LOG).size > 20 * 1024 * 1024) fs.renameSync(LOG, `${LOG}.1`)
  } catch {}
}

/** igor runs in a terminal (`pnpm start`): stop that one, the service takes its place */
async function takeOver() {
  const pid = terminalIgor()
  if (pid === null) throw new Error('igor is already running in a terminal. Stop it there first (Ctrl+C), then run this again.')
  process.kill(pid, 'SIGTERM')
  if (!(await waitFor(() => terminalIgor() === null, 30_000))) throw new Error("The igor running in a terminal isn't stopping. Stop it there (Ctrl+C), then run this again.")
  console.log('Stopped the igor that was running in a terminal.')
}

/** the process listening on igor's port, if it's really igor's server */
function terminalIgor(): number | null {
  const read = (cmd: string, args: string[]) => {
    try {
      return execFileSync(cmd, args, { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    } catch {
      return ''
    }
  }
  const pid = Number(read('/usr/sbin/lsof', ['-nP', '-t', `-iTCP:${settings().port}`, '-sTCP:LISTEN']).split('\n')[0])
  if (!pid) return null
  const command = (p: number) => read('/bin/ps', ['-o', 'command=', '-p', String(p)])
  const parent = Number(read('/bin/ps', ['-o', 'ppid=', '-p', String(pid)]))
  return isTerminalIgor(command(pid), parent ? command(parent) : '') ? pid : null
}

/** `pnpm start`, by its command line; not `pnpm dev`, whose watcher (the parent) would start it again */
export const isTerminalIgor = (command: string, parent: string) =>
  /(^|[\s/])src\/server\/main\.ts(\s|$)/.test(command) && !/\swatch(\s|$)/.test(parent)

async function install() {
  if (!fs.existsSync(path.join(REPO, 'node_modules/tsx'))) throw new Error(`Dependencies aren't installed in ${REPO}: run pnpm install first.`)
  if (!isLoaded() && (await answering())) await takeOver()
  fs.mkdirSync(path.dirname(LOG), { recursive: true })
  fs.mkdirSync(path.dirname(PLIST), { recursive: true })
  rotateLog()
  const plist = buildPlist({ node: nodeBinary(), repo: REPO, home: HOME, log: LOG, igorHome: process.env.IGOR_HOME })
  if (isLoaded()) {
    launchctl(['bootout', `${domain()}/${LABEL}`])
    await waitFor(() => !isLoaded(), 35_000)
  }
  fs.writeFileSync(PLIST, plist, { mode: 0o644 })
  launchctl(['enable', `${domain()}/${LABEL}`], { quiet: true })
  if (!launchctl(['bootstrap', domain(), PLIST]).ok) throw new Error('launchd did not accept the service; see the message above.')
  await report('igor is running in the background. It starts again by itself when you log in.\nOpen it with "pnpm open".')
}

async function uninstall() {
  if (isLoaded()) {
    launchctl(['bootout', `${domain()}/${LABEL}`])
    await waitFor(() => !isLoaded(), 35_000)
  }
  fs.rmSync(PLIST, { force: true })
  console.log(`igor is stopped and no longer starts by itself. Your data in ${paths.home} is untouched.`)
}

async function restart() {
  if (!isLoaded()) throw new Error('igor isn\'t installed as a service; run "pnpm service install" first.')
  rotateLog()
  if (!launchctl(['kickstart', '-k', `${domain()}/${LABEL}`]).ok) throw new Error('restart failed; see the message above.')
  // the old one may still answer while it stops
  await new Promise((r) => setTimeout(r, 1_000))
  await report('igor restarted and is running in the background.')
}

/** waits for a fresh start to answer; a first start has little to do before that */
async function report(up: string) {
  if (await waitAnswering(30_000)) console.log(up)
  else throw new Error(`igor was started but isn't answering on ${localUrl()} yet. Its log says why:\n  ${LOG}`)
}

async function status() {
  if (!isLoaded()) {
    console.log((await answering()) ? `igor is running in a terminal (${localUrl()}), not as a service.` : 'igor isn\'t installed as a service. "pnpm service install" does that.')
    return
  }
  const up = await waitAnswering(10_000)
  const { out } = launchctl(['print', `${domain()}/${LABEL}`], { quiet: true })
  const field = (name: string) => new RegExp(`^\\s*${name} = (.+)$`, 'm').exec(out)?.[1]?.trim()
  const pid = field('pid')
  const lastExit = field('last exit code')
  if (up) console.log(`igor is running in the background${pid ? ` (pid ${pid})` : ''}: ${localUrl()}`)
  else console.log(`igor is installed as a service but isn't answering on ${localUrl()}${lastExit && /^[1-9]/.test(lastExit) ? ` (its last run ended with code ${lastExit})` : ''}.`)
  console.log(`Folder: ${field('working directory') ?? REPO}\nLog: ${path.join(paths.logs, 'igor.log')}`)
  // a crash before igor is up only shows in the service's raw output
  if (!up) console.log(`If that log says nothing new, see ${field('stdout path') ?? LOG}`)
  if (!up) process.exitCode = 1
}

async function main() {
  const [cmd] = process.argv.slice(2)
  if (process.platform !== 'darwin') throw new Error('The service script is for macOS (launchd).')
  switch (cmd) {
    case 'install':
      return install()
    case 'uninstall':
      return uninstall()
    case 'restart':
      return restart()
    case 'status':
      return status()
    case 'plist':
      return void process.stdout.write(buildPlist({ node: nodeBinary(), repo: REPO, home: HOME, log: LOG, igorHome: process.env.IGOR_HOME }))
    default:
      console.log('usage: pnpm service install | status | restart | uninstall')
      process.exitCode = 2
  }
}

function isEntry(): boolean {
  try {
    return import.meta.filename === fs.realpathSync(process.argv[1] ?? '')
  } catch {
    return false
  }
}

if (isEntry()) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e))
    process.exit(1)
  })
}
