// Runs igor as a macOS launchd agent (boo.igor.server): starts at login, restarts if it dies.
//
//   node --import tsx scripts/service.ts install    write the plist and start it
//   node --import tsx scripts/service.ts uninstall  stop it and remove the plist
//   node --import tsx scripts/service.ts restart    restart it (after pulling or building)
//   node --import tsx scripts/service.ts status     is it loaded, running and answering?
//   node --import tsx scripts/service.ts plist      print the plist without installing
//
// It runs the checkout this script lives in, with the Node binary that runs this script.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const LABEL = 'boo.igor.server'

const HOME = os.homedir()
const REPO = path.resolve(import.meta.dirname, '..')
const IGOR_HOME = process.env.IGOR_HOME ?? path.join(HOME, '.igor')
const LOG = path.join(IGOR_HOME, 'logs', 'server.log')
const PLIST = path.join(HOME, 'Library/LaunchAgents', `${LABEL}.plist`)
const PORT = readPort()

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

function readPort(): number {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(IGOR_HOME, 'settings.json'), 'utf8'))
    if (typeof s.port === 'number') return s.port
  } catch {}
  return 7420
}

function readLocalKey(): string | null {
  try {
    return fs.readFileSync(path.join(IGOR_HOME, 'secrets', 'local-key'), 'utf8').trim() || null
  } catch {
    return null
  }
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

/** Node 24+, resolved through version-manager shims (fnm's per-shell paths disappear) */
function nodeBinary(): string {
  const major = Number(process.versions.node.split('.')[0])
  if (major < 24) throw new Error(`igor needs Node 24 or newer; this is ${process.versions.node}.`)
  return fs.realpathSync(process.execPath)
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

async function install() {
  if (!fs.existsSync(path.join(REPO, 'node_modules/tsx'))) throw new Error(`Dependencies aren't installed in ${REPO}: run pnpm install first.`)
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
  console.log(`installed ${LABEL}: runs ${REPO}\nlogs: ${LOG}`)
  await status()
}

async function uninstall() {
  if (isLoaded()) {
    launchctl(['bootout', `${domain()}/${LABEL}`])
    await waitFor(() => !isLoaded(), 35_000)
  }
  fs.rmSync(PLIST, { force: true })
  console.log(`${LABEL} stopped and removed (data in ${IGOR_HOME} is untouched)`)
}

async function restart() {
  if (!isLoaded()) throw new Error(`${LABEL} isn't installed; run: node --import tsx scripts/service.ts install`)
  rotateLog()
  if (!launchctl(['kickstart', '-k', `${domain()}/${LABEL}`]).ok) throw new Error('restart failed; see the message above.')
  console.log(`restarted ${LABEL}`)
  await status()
}

async function answering(): Promise<boolean> {
  try {
    // igor trusts no local caller without its local key (~/.igor/secrets/local-key)
    const key = readLocalKey()
    const res = await fetch(`http://127.0.0.1:${PORT}/api/setup`, { headers: key ? { 'x-igor-key': key } : {}, signal: AbortSignal.timeout(3000) })
    return res.status < 500
  } catch {
    return false
  }
}

async function status() {
  if (!isLoaded()) {
    console.log(`${LABEL}: not installed`)
    return
  }
  const { out } = launchctl(['print', `${domain()}/${LABEL}`], { quiet: true })
  const field = (name: string) => new RegExp(`^\\s*${name} = (.+)$`, 'm').exec(out)?.[1]?.trim()
  const state = field('state') ?? 'unknown'
  const pid = field('pid')
  const lastExit = field('last exit code')
  console.log(`${LABEL}: ${state}${pid ? ` (pid ${pid})` : ''}${lastExit && lastExit !== '0' ? `, last exit: ${lastExit}` : ''}`)
  // give a freshly started server a moment before saying it's not answering
  const up = await (async () => {
    for (let i = 0; i < 10; i++) {
      if (await answering()) return true
      await new Promise((r) => setTimeout(r, 1000))
    }
    return false
  })()
  console.log(up ? `answering on http://127.0.0.1:${PORT}` : `not answering on port ${PORT} yet; check ${LOG}`)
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
      console.log('usage: node --import tsx scripts/service.ts install | uninstall | restart | status | plist')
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
