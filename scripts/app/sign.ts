// Signs everything inside igor.app, inside out, and checks the result.
//
//   bun scripts/app/sign.ts build/igor.app [identity]
//
// The identity is a Developer ID certificate's name or fingerprint; without one it is signed ad hoc,
// for this Mac only, but otherwise the same (hardened runtime, entitlements), so what a release would
// break breaks in development too.
//
// Why not `codesign --deep`: each program needs its own entitlements, and --deep doesn't see the ones
// under Resources.
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

type Entitlements = Record<string, unknown>

/**
 * The file in macos/ with what a program may do beyond the hardened runtime; each says why. Anything else
 * keeps the entitlements it came with.
 */
export function entitlementsFile(program: string, main: string): string | null {
  if (program === main) return 'app.entitlements'
  const name = path.basename(program)
  return path.dirname(program).endsWith('/Resources/igor/bin') && ['bun', 'limactl'].includes(name) ? `${name}.entitlements` : null
}

/** Mach-O, thin or universal. Java class files share the universal magic; their "count" is a version ≥ 45. */
export function isMachO(head: Buffer): boolean {
  if (head.length < 8) return false
  const magic = head.readUInt32BE(0)
  if ([0xcffaedfe, 0xcefaedfe].includes(magic)) return true
  return [0xcafebabe, 0xcafebabf].includes(magic) && head.readUInt32BE(4) < 45
}

function isMachOFile(file: string): boolean {
  const fd = fs.openSync(file, 'r')
  try {
    const head = Buffer.alloc(8)
    return fs.readSync(fd, head) === 8 && isMachO(head)
  } finally {
    fs.closeSync(fd)
  }
}

/** Every Mach-O file and every nested bundle, in the order they must be signed; the app itself is last. */
export function signingOrder(app: string): string[] {
  const files: string[] = []
  const bundles: string[] = [app]
  // not readdir's `recursive`: it follows links, and frameworks are full of them
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isFile() && isMachOFile(full)) files.push(full)
      if (!entry.isDirectory()) continue
      if (/\.(app|xpc|framework|bundle|appex)$/.test(entry.name) && infoPlist(full)) bundles.push(full)
      walk(full)
    }
  }
  walk(app)
  // a bundle's main program is signed with its bundle, once everything beside it is
  const mains = new Set(bundles.map(mainProgram))
  const depth = (p: string) => p.split('/').length
  return [...files.filter((f) => !mains.has(f)), ...bundles.sort((a, b) => depth(b) - depth(a))]
}

/** Undefined for what only looks like a bundle: npm packages have folders called something.app, too. */
const infoPlist = (bundle: string) => ['Contents/Info.plist', 'Resources/Info.plist', 'Info.plist'].map((p) => path.join(bundle, p)).find((p) => fs.existsSync(p))

function mainProgram(bundle: string): string {
  const name = execFileSync('plutil', ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', infoPlist(bundle)!], {
    encoding: 'utf8',
  }).trim()
  const file = [`Contents/MacOS/${name}`, name].map((p) => path.join(bundle, p)).find((p) => fs.existsSync(p))
  if (!file) throw new Error(`${bundle} has no program "${name}".`)
  return fs.realpathSync(file)
}

const convert = (plist: string, to: 'json' | 'xml1') => execFileSync('plutil', ['-convert', to, '-o', '-', '-'], { input: plist, encoding: 'utf8' })

/** The entitlements a program is signed with now (none when it isn't signed). */
function currentEntitlements(file: string): Entitlements {
  const { stdout } = spawnSync('codesign', ['-d', '--entitlements', '-', '--xml', file], { encoding: 'utf8' })
  // codesign ends the XML with a NUL
  return stdout?.trim() ? JSON.parse(convert(stdout.replace(/\0/g, ''), 'json')) : {}
}

function codesign(args: string[]): string {
  const r = spawnSync('codesign', args, { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`codesign ${args.at(-1)}: ${r.stderr.trim()}`)
  return r.stdout + r.stderr
}

function signApp(app: string, identity: string): number {
  const adHoc = identity === '-'
  const main = mainProgram(app)
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-sign-'))
  const items = signingOrder(app)
  try {
    items.forEach((item, i) => {
      const own = entitlementsFile(fs.statSync(item).isDirectory() ? mainProgram(item) : item, main)
      const entitlements: Entitlements = own ? JSON.parse(convert(fs.readFileSync(path.join(import.meta.dirname, '../../macos', own), 'utf8'), 'json')) : currentEntitlements(item)
      // for debuggers; Apple refuses to notarize it
      delete entitlements['com.apple.security.get-task-allow']
      // an ad hoc signature has no team, so the app couldn't load its own Sparkle.framework
      if (adHoc && item === app) entitlements['com.apple.security.cs.disable-library-validation'] = true
      const file = path.join(temp, `${i}.plist`)
      const args = ['--force', '--sign', identity, '--options', 'runtime', adHoc ? '--timestamp=none' : '--timestamp']
      if (Object.keys(entitlements).length > 0) {
        fs.writeFileSync(file, convert(JSON.stringify(entitlements), 'xml1'))
        args.push('--entitlements', file)
      }
      codesign([...args, item])
    })
  } finally {
    fs.rmSync(temp, { recursive: true })
  }
  return items.length
}

/** Apple checks the same during notarization, but only says so half an hour later. */
function checkApp(app: string, identity: string): void {
  codesign(['--verify', '--deep', '--strict', app])
  const teams = new Set<string>()
  for (const item of signingOrder(app)) {
    codesign(['--verify', '--strict', item])
    const details = codesign(['-dvv', item])
    if (!/flags=0x[0-9a-f]+\([^)]*\bruntime\b/.test(details)) throw new Error(`${item} is signed without the hardened runtime.`)
    if (currentEntitlements(item)['com.apple.security.get-task-allow']) throw new Error(`${item} allows debuggers.`)
    if (identity === '-') continue
    if (!/^Authority=Developer ID Application: /m.test(details)) throw new Error(`${item} isn't signed with a Developer ID.`)
    if (!/^Timestamp=/m.test(details)) throw new Error(`${item} has no secure timestamp.`)
    teams.add(/^TeamIdentifier=(.*)$/m.exec(details)?.[1] ?? '')
  }
  if (teams.size > 1) throw new Error(`Signed by more than one team: ${[...teams].join(', ')}`)
}

/**
 * The programs that need an entitlement to even start (Bun's JIT) or that igor starts first. Only signed ad hoc, which
 * has the same entitlements: a release is signed where the secrets are, and nothing that was built is run there.
 */
function tryPrograms(app: string): void {
  const bin = path.join(app, 'Contents/Resources/igor/bin')
  const js = 'new WebAssembly.Module(Buffer.from("0061736d01000000","hex")); let n = 0; for (let i = 0; i < 1e6; i++) n += i'
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-sign-home-')) // some write to it even for --version
  const env = { PATH: '/usr/bin:/bin', HOME: home }
  try {
    execFileSync(path.join(bin, 'bun'), ['-e', js], { env })
    for (const name of ['limactl', 'colima', 'docker']) if (fs.existsSync(path.join(bin, name))) execFileSync(path.join(bin, name), ['--version'], { env, stdio: 'ignore' })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const [target, identity = '-'] = process.argv.slice(2)
  if (!target) {
    console.error('Usage: bun scripts/app/sign.ts <igor.app> [identity]')
    process.exit(1)
  }
  try {
    const app = fs.realpathSync(target)
    const count = signApp(app, identity)
    checkApp(app, identity)
    if (identity === '-') tryPrograms(app)
    console.log(`Signed ${count} programs and bundles in ${target}${identity === '-' ? ' (ad hoc)' : ''}.`)
  } catch (err) {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  }
}
