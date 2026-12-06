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
export const COMMAND = IS_APP ? 'igor' : 'bun igor'

/** "/Applications/igor.app", when igor's files are in one */
export function appBundle(dir = paths.repo): string | null {
  const m = /^(.+\.app)\/Contents\/Resources\/igor$/.exec(dir)
  return m ? m[1] : null
}

export function bundleId(bundle: string): string | null {
  try {
    return execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(bundle, 'Contents/Info.plist')], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

/**
 * Where a Bun will still be after an update, if that can be known: Homebrew deletes a version's folder when it
 * upgrades, but <prefix>/opt/bun always points to the current one.
 */
export function lastingBun(real: string): string {
  const m = real.match(/^(.*)\/Cellar\/bun\/[^/]+\/bin\/bun$/)
  return m ? `${m[1]}/opt/bun/bin/bun` : real
}

function sourceBun(): string {
  const real = fs.realpathSync(process.execPath)
  const lasting = lastingBun(real)
  return fs.existsSync(lasting) ? lasting : real
}

/**
 * Bun runs code and takes settings from files in the folder it is started in (bunfig.toml, .env), and downloads
 * a package it can't find. None of that may happen to igor. `bin/igor` has the same (scripts/app/build-server.ts).
 */
export const BUN_FLAGS = ['--config=/dev/null', '--no-env-file', '--no-install']

/** What Bun downloads and compiles stays in igor's home, and it reports nothing to anybody. */
export const BUN_ENV = {
  BUN_INSTALL_CACHE_DIR: path.join(paths.cache, 'bun'),
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: path.join(paths.cache, 'bun-code'),
  DO_NOT_TRACK: '1',
}

/** igor's own settings in the environment, kept when it moves to the background */
const KEPT = ['IGOR_HOME', 'IGOR_DEBUG', 'IGOR_IMAGE_REPO', 'IGOR_COMPUTER_PORT']

/** `open` arguments that start the app for this igor: with another home, the app has to be told. */
export const openApp = (bundle: string) => [...(process.env.IGOR_HOME ? ['--env', `IGOR_HOME=${process.env.IGOR_HOME}`] : []), bundle]

export interface ServerCommand {
  argv: string[]
  cwd: string
  env: Record<string, string>
}

/** How the system starts igor's server in the background. Nothing of the caller's environment but what igor reads. */
export function serverCommand(): ServerCommand {
  const env: Record<string, string> = { LANG: 'en_US.UTF-8', NODE_ENV: 'production', IGOR_SERVICE: '1', ...BUN_ENV }
  for (const name of KEPT) if (process.env[name]) env[name] = process.env[name]!
  const system = '/usr/bin:/bin:/usr/sbin:/sbin'
  if (IS_APP) {
    return {
      argv: [path.join(paths.repo, 'bin/bun'), ...BUN_FLAGS, path.join(paths.repo, 'server/main.mjs')],
      cwd: HOME,
      env: { ...env, PATH: system, IGOR_APP: '1', IGOR_RESOURCES: paths.repo },
    }
  }
  const bun = sourceBun()
  return {
    argv: [bun, ...BUN_FLAGS, path.join(paths.repo, 'src/server/main.ts')],
    cwd: paths.repo,
    env: { ...env, PATH: [path.dirname(bun), path.join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', system].join(':') },
  }
}
