import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_RINGTONE } from '@shared/ring'
import type { AgentUpdates } from '@shared/types'

// Bun sends requests through the proxy of the environment (http_proxy), also those to this very machine: igor's key
// and connectors' tokens would go to whoever runs it. A proxy has no part in what stays here.
for (const name of ['NO_PROXY', 'no_proxy']) {
  const others = process.env[name]
  if (others !== '*') process.env[name] = [others, 'localhost', '127.0.0.1', '::1'].filter(Boolean).join(',')
}

/** (Bun's os.homedir() doesn't follow a HOME that is set later, which tests do) */
export const HOME = process.env.HOME || os.homedir()
/** Two signs of `bun test`, because a test that isn't recognized would write into the person's own igor. */
export const IS_TEST = process.env.NODE_ENV === 'test' || process.argv[1]?.endsWith('.test.ts')
/** igor's home. In a test without an explicit IGOR_HOME it is a throwaway temp folder, never the live one. */
export const IGOR_HOME = process.env.IGOR_HOME ?? (IS_TEST ? fs.mkdtempSync(path.join(os.tmpdir(), 'igor-test-home-')) : path.join(HOME, '.igor'))
export const IS_DEV = process.env.IGOR_DEV === '1'
/** running as igor.app (its launcher sets this): bundled tools, nobody has a checkout */
export const IS_APP = process.env.IGOR_APP === '1'
/** kept running by the system in the background (its launchd job sets this), not by somebody in a terminal */
export const IS_SERVICE = process.env.IGOR_SERVICE === '1'
/** where igor's own files are: the checkout, or Contents/Resources/igor of the app (read-only there, and it can move between runs) */
const RESOURCES = IS_APP ? path.resolve(process.env.IGOR_RESOURCES || path.join(import.meta.dirname, '..')) : path.resolve(import.meta.dirname, '../..')

export const paths = {
  home: IGOR_HOME,
  db: path.join(IGOR_HOME, 'igor.db'),
  settings: path.join(IGOR_HOME, 'settings.json'),
  secrets: path.join(IGOR_HOME, 'secrets'),
  shared: path.join(IGOR_HOME, 'shared'),
  agents: path.join(IGOR_HOME, 'agents'),
  connectors: path.join(IGOR_HOME, 'connectors'),
  /** plugins from the index, as they were published; what they keep is in connectors/ */
  plugins: path.join(IGOR_HOME, 'plugins'),
  channels: path.join(IGOR_HOME, 'channels'),
  files: path.join(IGOR_HOME, 'files'),
  logs: path.join(IGOR_HOME, 'logs'),
  /** everything igor says, and in the background what crashes it */
  log: path.join(IGOR_HOME, 'logs', 'igor.log'),
  /** Colima's and Lima's home: igor's VM, apart from the person's own Colima and gone with igor's home */
  vm: path.join(IGOR_HOME, 'vm'),
  /** the docker CLI's config (the context of igor's VM), so ~/.docker is never touched */
  docker: path.join(IGOR_HOME, 'docker'),
  /** downloads that can be fetched again (Colima's, and npm's for connectors); safe to delete */
  cache: path.join(IGOR_HOME, 'cache'),
  /** git repository with the history of agents/ and shared/ (computer/history.ts) */
  history: path.join(IGOR_HOME, 'history.git'),
  /** the app's copies of computer/runtime, one per version of it (computer/vm.ts) */
  runtime: path.join(IGOR_HOME, 'runtime'),
  /** where a backup of igor is put together */
  backups: path.join(IGOR_HOME, 'backups'),
  /** a backup being restored (backups/restore.ts), and what was here before the last ones were */
  restore: path.join(IGOR_HOME, 'restore'),
  beforeRestore: path.join(IGOR_HOME, 'before-restore'),
  /** root of igor's own files (for prompts/, computer/, dist/) */
  repo: RESOURCES,
  /** scripts some connectors run as their own process */
  helpers: path.join(RESOURCES, IS_APP ? 'connectors' : 'src/server/connectors'),
}

export interface Settings {
  port: number
  /** igor runs in the background from the moment its person logs in (Settings → igor on this Mac) */
  startAtLogin: boolean
  publicUrl: string
  /** viewAud: the Access application of the screen's address, when it has one of its own; '' = the same as igor's */
  access: { teamDomain: string; aud: string; viewAud: string }
  /** Claude Code runs inside the computer (the version igor chose: brains/harness.ts), and keeps its sign-in there */
  claude: { defaultModel: string }
  /** ChatGPT (Codex in the computer; its sign-in stays out of there, in secrets/) */
  codex: { defaultModel: string }
  computer: {
    colimaProfile: string
    /** docker context of the VM; empty = Colima's for the profile ("colima-<profile>") */
    dockerContext: string
    container: string
    /**
     * The tested image the computer runs (igor-computer:<sha12>); igor sets it after an image passes
     * computer/test.sh. Empty until the first image is ready.
     */
    image: string
    /**
     * Where prebuilt images are pulled from (ghcr.io/<owner>/igor-computer), for a fork that publishes
     * its own; empty = $IGOR_IMAGE_REPO, else upstream's
     */
    imageRepo: string
    /** Container memory cap in docker's format ("12g", "12288m"); empty = 85% of the VM's memory */
    memory: string
    /** Size of the Colima VM; 0 = sized for this Mac (half its memory up to 16 GiB, half its CPUs up to 8, 100 GiB disk) */
    vm: { cpus: number; memoryGiB: number; diskGiB: number }
    /** Port of the live view on this Mac (127.0.0.1): its own origin too, beside igor's */
    viewPort: number
    /**
     * Port on this machine where the container itself serves its screen (127.0.0.1, with a password only igor has):
     * igor shows it to people on viewPort. igor takes another one by itself when something else has it.
     */
    streamPort: number
    /** The live view's address through the tunnel: an origin of its own, so container content never runs as igor's. The web app embeds `${viewOrigin}/computer/` */
    viewOrigin: string
  }
  /** where igor's own backups go (backups/backups.ts); empty = none are made */
  backups: { folder: string }
  /** calls: which voice the assistants speak with, and what it sounds like when they call */
  voice: { voice: string; ringtone: string; multilingual?: boolean }
  /** agents: when Claude Code and Codex in the computer are updated by themselves (brains/harness.ts) */
  updates: { agents: AgentUpdates }
  /** who igor works for; empty until onboarding (see owner.ts; "about" lives in shared/USER.md) */
  owner: {
    name: string
    timezone: string
    /** the owner's own Matrix ID (whom the assistants' Matrix accounts DM); unset = never saved, '' = cleared */
    matrixUserId?: string
    showsWork?: boolean
  }
}

// Deployment-specific values (public URL, Cloudflare Access, the live view's address) are empty here and
// set in settings.json; publicUrl falls back to igor on this Mac.
const defaults: Settings = {
  port: 7420,
  startAtLogin: true,
  publicUrl: '',
  access: { teamDomain: '', aud: '', viewAud: '' },
  claude: {
    defaultModel: 'claude-opus-5-5',
  },
  codex: {
    defaultModel: 'gpt-6.3-astra',
  },
  computer: {
    colimaProfile: 'igor',
    dockerContext: '',
    container: 'igor-computer',
    image: '',
    imageRepo: '',
    memory: '',
    vm: { cpus: 0, memoryGiB: 0, diskGiB: 0 },
    viewPort: 7430,
    streamPort: 7431,
    viewOrigin: '',
  },
  backups: { folder: '' },
  voice: { voice: 'alba', ringtone: DEFAULT_RINGTONE },
  updates: { agents: 'manual' },
  owner: { name: '', timezone: '' },
}

function deepMerge<T>(base: T, over: any): T {
  if (!over || typeof over !== 'object') return base
  const out: any = Array.isArray(base) ? [...(base as any)] : { ...base }
  for (const [k, v] of Object.entries(over)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? deepMerge((base as any)[k] ?? {}, v) : v
  }
  return out
}

/** All of it or nothing: when the disk is full or the Mac goes off meanwhile, what was there stays. */
export function writeAtomic(file: string, content: string, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  try {
    const fd = fs.openSync(tmp, 'wx', mode)
    try {
      fs.writeFileSync(fd, content)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmp, file)
  } catch (e) {
    fs.rmSync(tmp, { force: true })
    throw e
  }
}

export function ensureHome() {
  for (const dir of [paths.home, paths.secrets, paths.shared, paths.agents, paths.connectors, paths.plugins, paths.channels, paths.files, paths.logs]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  fs.chmodSync(paths.home, 0o700)
  fs.chmodSync(paths.secrets, 0o700)
}

/** read settings.json again: somebody may have changed it by hand */
export function rereadSettings() {
  cached = null
}

/** what settings.json says itself, without the defaults (nothing when it can't be read) */
export function savedSettings(file = paths.settings): DeepPartial<Settings> {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) ?? {}
  } catch {
    return {}
  }
}

/** Why settings.json can't be used, for who wrote in it; null: it can. igor doesn't run on the defaults instead. */
export function settingsProblem(): string | null {
  try {
    const is = JSON.parse(fs.readFileSync(paths.settings, 'utf8'))
    return is && typeof is === 'object' && !Array.isArray(is) ? null : `igor can’t read its settings. Correct ${paths.settings}, or delete it to start with new ones.`
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException
    return code === 'ENOENT' ? null : `igor can’t read its settings (${message}). Correct ${paths.settings}, or delete it to start with new ones.`
  }
}

let cached: Settings | null = null
export function settings(): Settings {
  if (cached) return cached
  const file = savedSettings()
  const merged = deepMerge(defaults, file)
  if (!merged.publicUrl) merged.publicUrl = `http://localhost:${merged.port}`
  cached = merged
  return merged
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends unknown[] ? T[K] : DeepPartial<T[K]>) : T[K] }

/** Merge `patch` into settings.json (nested objects merge; only the given keys are written). */
export function updateSettings(patch: DeepPartial<Settings>) {
  // a file with a mistake in it is somebody's work
  const problem = settingsProblem()
  if (problem) throw new Error(problem)
  writeAtomic(paths.settings, JSON.stringify(deepMerge(savedSettings(), patch), null, 2))
  cached = null
}

export function readSecret(name: string): string | null {
  try {
    return fs.readFileSync(path.join(paths.secrets, name), 'utf8').trim()
  } catch {
    return null
  }
}

export function writeSecret(name: string, value: string) {
  fs.mkdirSync(paths.secrets, { recursive: true, mode: 0o700 })
  writeAtomic(path.join(paths.secrets, name), value, 0o600)
}
