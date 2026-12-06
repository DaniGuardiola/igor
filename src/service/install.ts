// Which igor this is: the app, or a checkout of the code. And how its server is started.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { HOME, IS_APP, paths } from '../server/config'

export interface Version {
  version: string
  /** goes up with every build of the app; null from source */
  build: number | null
  commit: string | null
}

/** The version of the igor in a folder (the app's Resources/igor, or a checkout). Null: there is none. */
export function versionOf(dir: string): Version | null {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, 'version.json'), 'utf8'))
    return { version: String(v.version), build: Number(v.build) || null, commit: v.commit ?? null }
  } catch {}
  try {
    return { version: String(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version), build: null, commit: null }
  } catch {
    return null
  }
}

/** this igor's own, as it was when it started: an update may have replaced the files since */
export const VERSION: Version = versionOf(paths.repo) ?? { version: 'unknown', build: null, commit: null }

/** what people type */
export const COMMAND = IS_APP ? 'igor' : 'pnpm igor'

/** "/Applications/igor.app", when igor's files are in one */
export function appBundle(dir = paths.repo): string | null {
  const m = /^(.+\.app)\/Contents\/Resources\/igor$/.exec(dir)
  return m ? m[1] : null
}

export function bundleId(bundle: string): string | null {
  try {
    return execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(bundle, 'Contents/Info.plist')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

/**
 * Where a Node binary will still be after an update, if that can be known: Homebrew deletes a version's
 * folder when it upgrades, but <prefix>/opt/<formula> always points to the current one.
 */
export function lastingNode(real: string): string {
  const m = real.match(/^(.*)\/Cellar\/(node(?:@\d+)?)\/[^/]+\/bin\/node$/)
  return m ? `${m[1]}/opt/${m[2]}/bin/node` : real
}

/** Node 24+, resolved through version-manager shims (fnm's per-shell paths disappear) */
function sourceNode(): string {
  const real = fs.realpathSync(process.execPath)
  const lasting = lastingNode(real)
  return fs.existsSync(lasting) ? lasting : real
}

/** igor's own settings in the environment, kept when it moves to the background */
const KEPT = ['IGOR_HOME', 'IGOR_DEBUG', 'IGOR_IMAGE_REPO', 'IGOR_COMPUTER_PORT']

export interface ServerCommand {
  argv: string[]
  cwd: string
  env: Record<string, string>
}

/** How the system starts igor's server in the background. Nothing of the caller's environment but what igor reads. */
export function serverCommand(): ServerCommand {
  const env: Record<string, string> = { LANG: 'en_US.UTF-8', NODE_ENV: 'production', IGOR_SERVICE: '1' }
  for (const name of KEPT) if (process.env[name]) env[name] = process.env[name]!
  const system = '/usr/bin:/bin:/usr/sbin:/sbin'
  if (IS_APP) {
    return {
      argv: [path.join(paths.repo, 'bin/node'), path.join(paths.repo, 'server/main.mjs')],
      cwd: HOME,
      env: { ...env, PATH: system, IGOR_APP: '1', IGOR_RESOURCES: paths.repo },
    }
  }
  const node = sourceNode()
  return {
    argv: [node, '--import', 'tsx', path.join(paths.repo, 'src/server/main.ts')],
    cwd: paths.repo,
    env: { ...env, PATH: [path.dirname(node), path.join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', system].join(':') },
  }
}
