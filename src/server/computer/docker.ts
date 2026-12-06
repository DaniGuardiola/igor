// Low-level helpers for the computer: run docker/colima with timeouts, bounded output and a clean
// kill, plus the exact `docker run` arguments of the computer container.
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { IS_APP, paths, readSecret, settings, writeSecret } from '../config'
import { ownerTimezone } from '../owner'
import { containerMemory, contextForProfile, RUNTIME_DIR, vmMemoryGiB } from './vm'

/** desktop user inside the container */
export const USER = 'abc'
export const WORKSPACE = '/config/workspace'
/** where computer/runtime (igor-run, browser, guide.md) is bound read-only */
export const RUNTIME_MOUNT = '/opt/igor/runtime'
export const CHROME_PROFILE = '/config/chrome'
export const CDP_PORT = 9222

/** the app brings its own docker, colima and limactl, and uses no others */
const BUNDLED_BIN = path.join(paths.repo, 'bin')
const TOOL_DIRS = IS_APP ? [BUNDLED_BIN] : ['/opt/homebrew/bin', '/usr/local/bin']

/** Find a CLI the way a launchd agent can (its PATH is minimal). */
export function findBinary(name: string): string {
  for (const dir of [...TOOL_DIRS, '/usr/bin']) {
    const p = path.join(dir, name)
    try {
      fs.accessSync(p, fs.constants.X_OK)
      return p
    } catch {}
  }
  return name
}

/** Is there a docker and a colima to run the computer with? */
export const toolsMissing = () => findBinary('docker') === 'docker' || findBinary('colima') === 'colima'

/**
 * Environment of docker, colima and the scripts that use them: a PATH with both and limactl, and
 * Colima's, Lima's and docker's own state under igor's home instead of ~/.colima and ~/.docker. What
 * the person set for their own Colima or docker (COLIMA_*, LIMA_*, DOCKER_*) doesn't apply to igor's.
 */
export function toolEnv(): NodeJS.ProcessEnv {
  const system = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']
  const cur = (process.env.PATH ?? '').split(':').filter(Boolean)
  const env: NodeJS.ProcessEnv = { PATH: [...new Set(IS_APP ? [...TOOL_DIRS, ...system] : [...cur, ...TOOL_DIRS, ...system])].join(':') }
  for (const [k, v] of Object.entries(process.env)) if (k !== 'PATH' && !/^(COLIMA|LIMA|DOCKER)_/.test(k)) env[k] = v
  env.COLIMA_HOME = paths.vm
  env.COLIMA_CACHE_HOME = path.join(paths.cache, 'colima')
  // a context the owner named in settings.json is one of their own
  if (!settings().computer.dockerContext) env.DOCKER_CONFIG = paths.docker
  return env
}

/**
 * Collects a stream's text keeping the first `head` and last `tail` characters, so a command that
 * prints megabytes never grows memory. `toString()` marks the cut.
 */
export class BoundedText {
  private headBuf = ''
  private tailBuf = ''
  private dropped = 0
  constructor(
    private head = 8_000,
    private tail = 12_000,
  ) {}
  push(chunk: string) {
    if (this.headBuf.length < this.head) {
      const take = Math.min(this.head - this.headBuf.length, chunk.length)
      this.headBuf += chunk.slice(0, take)
      chunk = chunk.slice(take)
    }
    if (!chunk) return
    this.tailBuf += chunk
    if (this.tailBuf.length > this.tail) {
      this.dropped += this.tailBuf.length - this.tail
      this.tailBuf = this.tailBuf.slice(this.tailBuf.length - this.tail)
    }
  }
  get truncated() {
    return this.dropped > 0
  }
  toString() {
    if (!this.dropped) return this.headBuf + this.tailBuf
    return `${this.headBuf}\n\n… [${this.dropped} characters cut] …\n\n${this.tailBuf}`
  }
}

export interface RunResult {
  code: number | null
  stdout: string
  stderr: string
  /** raw stdout when `binary` was asked for */
  bytes?: Buffer
  timedOut: boolean
  aborted: boolean
}

export interface RunOptions {
  timeoutMs: number
  signal?: AbortSignal
  /** stdin (text or bytes: an upload) */
  input?: string | Buffer
  /** collect stdout as bytes (screenshots, files); capped at maxBytes */
  binary?: boolean
  maxBytes?: number
  /** head/tail sizes for text output */
  head?: number
  tail?: number
  /** extra environment for the child */
  env?: Record<string, string>
  /** every chunk of output as it arrives (progress) */
  onData?: (chunk: string, stream: 'stdout' | 'stderr') => void
  /** after a timeout/abort, how long the SIGTERMed group gets before SIGKILL (default 3 s) */
  killGraceMs?: number
}

/**
 * Run a command with a hard timeout. The child gets its own process group, which is killed on
 * timeout/abort (SIGTERM, then SIGKILL after 3 s). Never rejects: failures are in the result.
 */
export function run(cmd: string, args: string[], opts: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    const out = new BoundedText(opts.head, opts.tail)
    const err = new BoundedText(4_000, 4_000)
    const chunks: Buffer[] = []
    let bytes = 0
    let overflow = false
    let timedOut = false
    let aborted = false
    let settled = false
    let killTimer: NodeJS.Timeout | null = null

    let child: ReturnType<typeof spawn>
    try {
      child = spawn(cmd, args, { detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...toolEnv(), ...opts.env } })
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: String(e), timedOut: false, aborted: false })
      return
    }

    const killGroup = (sig: NodeJS.Signals) => {
      if (child.pid == null) return
      try {
        process.kill(-child.pid, sig)
      } catch {
        try {
          child.kill(sig)
        } catch {}
      }
    }
    const stop = () => {
      killGroup('SIGTERM')
      killTimer ??= setTimeout(() => killGroup('SIGKILL'), opts.killGraceMs ?? 3_000)
    }
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, opts.timeoutMs)
    const onAbort = () => {
      aborted = true
      stop()
    }
    if (opts.signal) {
      if (opts.signal.aborted) onAbort()
      else opts.signal.addEventListener('abort', onAbort, { once: true })
    }

    child.stdout!.on('data', (d: Buffer) => {
      if (opts.onData && !opts.binary) opts.onData(d.toString('utf8'), 'stdout')
      if (opts.binary) {
        if (overflow) return
        bytes += d.length
        if (bytes > (opts.maxBytes ?? 50 * 1024 * 1024)) {
          overflow = true
          stop()
          return
        }
        chunks.push(d)
      } else out.push(d.toString('utf8'))
    })
    child.stderr!.on('data', (d: Buffer) => {
      const t = d.toString('utf8')
      opts.onData?.(t, 'stderr')
      err.push(t)
    })
    child.stdin!.on('error', () => {})
    if (opts.input != null) child.stdin!.end(opts.input)
    else child.stdin!.end()

    const finish = (code: number | null, extraErr?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      opts.signal?.removeEventListener('abort', onAbort)
      // a timed-out group may leave grandchildren; make sure they go too
      if (timedOut || aborted || overflow) killGroup('SIGKILL')
      resolve({
        code,
        stdout: out.toString(),
        stderr: (err.toString() + (extraErr ? `\n${extraErr}` : '') + (overflow ? '\noutput too large' : '')).trim(),
        bytes: opts.binary ? Buffer.concat(chunks) : undefined,
        timedOut,
        aborted,
      })
    }
    child.on('error', (e) => finish(null, e.message))
    child.on('close', (code) => finish(code))
  })
}

/** docker context of the computer: settings computer.dockerContext, else Colima's for the profile */
export function dockerContext(): string {
  const c = settings().computer
  return c.dockerContext || contextForProfile(c.colimaProfile)
}

/** the docker CLI (tests point IGOR_DOCKER_BIN at a fake one) */
const dockerBin = () => process.env.IGOR_DOCKER_BIN || findBinary('docker')

export function docker(args: string[], opts: RunOptions): Promise<RunResult> {
  return run(dockerBin(), ['--context', dockerContext(), ...args], opts)
}

export function colima(args: string[], opts: RunOptions): Promise<RunResult> {
  fs.mkdirSync(paths.vm, { recursive: true }) // Colima uses ~/.colima when COLIMA_HOME doesn't exist
  return run(findBinary('colima'), args, opts)
}

export interface ExecOptions extends RunOptions {
  user?: string
  cwd?: string
  env?: Record<string, string>
  /**
   * Variables whose values must never be on a command line (tokens): docker gets a bare `-e NAME`
   * and reads the value from its own environment, so it shows in no argv and no `ps` on the Mac.
   */
  secretEnv?: Record<string, string>
}

/** igor-run in the computer: runs a harness as its own process group (see computer/runtime/igor-run) */
export const IGOR_RUN = `${RUNTIME_MOUNT}/igor-run`

/** Environment every command in the computer runs with (desktop user, display, user-level installs). */
export function execEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    HOME: '/config',
    USER: USER,
    DISPLAY: ':1',
    XAUTHORITY: '/config/.XDG/Xauthority',
    PATH: '/config/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    NPM_CONFIG_PREFIX: '/config/.local',
    // the image's base sets VIRTUAL_ENV=/lsiopy (the stream's private Python); never target it
    VIRTUAL_ENV: '',
    LANG: 'en_US.UTF-8',
    TZ: ownerTimezone(),
    ...extra,
  }
}

export interface ExecCommand {
  /** `docker` arguments, `--context` included */
  args: string[]
  /** extra environment for the docker CLI itself: the values of the bare `-e NAME`s */
  env: Record<string, string>
}

/**
 * The docker command line that runs `argv` in the computer, with exactly `env` (on top of the
 * image's own ENV) and the secrets as bare `-e NAME`. `interactive` keeps stdin open (-i).
 */
export function execCommand(argv: string[], o: { user?: string; cwd?: string; env?: Record<string, string>; secretEnv?: Record<string, string>; interactive?: boolean }): ExecCommand {
  const args = ['--context', dockerContext(), 'exec', ...(o.interactive ? ['-i'] : []), '-u', o.user ?? USER, '-w', o.cwd ?? WORKSPACE]
  const secret = o.secretEnv ?? {}
  for (const [k, v] of Object.entries(o.env ?? {})) if (!(k in secret)) args.push('-e', `${k}=${v}`)
  for (const k of Object.keys(secret)) args.push('-e', k)
  args.push(settings().computer.container, ...argv)
  return { args, env: { ...secret } }
}

/** docker exec into the computer as the desktop user. `argv` is the command (no shell). */
export function exec(argv: string[], opts: ExecOptions): Promise<RunResult> {
  const c = execCommand(argv, { user: opts.user, cwd: opts.cwd, env: execEnv(opts.env), secretEnv: opts.secretEnv, interactive: opts.input != null })
  return run(dockerBin(), c.args, { ...opts, env: c.env })
}

/**
 * A long-lived process in the computer with piped stdio (a harness, a sign-in under a pty). The
 * docker client gets its own process group on the Mac; killing it does NOT stop the process inside:
 * run the command through igor-run and stop it with `igor-run --kill <session>`.
 */
export function spawnExec(argv: string[], o: { user?: string; cwd?: string; env?: Record<string, string>; secretEnv?: Record<string, string> }): ChildProcess {
  const c = execCommand(argv, { ...o, interactive: true })
  return started(spawn(dockerBin(), c.args, { detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...toolEnv(), ...c.env } }))
}

/**
 * The child, or an error at once when its program is missing. Its 'error' event would come too early for
 * whoever awaits the child before listening, and as nobody's event it would be an uncaught exception.
 */
export function started(child: ChildProcess): ChildProcess {
  if (child.pid !== undefined) return child
  child.on('error', () => {})
  throw new Error(`${child.spawnfile} could not be started`)
}

/** `igor-run --kill <session>`: stops a session's process group in the computer (TERM, then KILL). */
export function killSession(session: string): Promise<RunResult> {
  return exec([IGOR_RUN, '--kill', session], { timeoutMs: 20_000, cwd: '/' })
}

/**
 * docker couldn't reach the computer (no container, not running, the VM or its docker context isn't
 * there), as opposed to the command in it failing. Before the first start there's no context yet:
 * "context not found: open …/meta.json: no such file or directory".
 */
export function computerAbsent(text: string): boolean {
  return /no such container|is not running|is restarting|cannot connect to the docker daemon|error during connect|unable to resolve docker endpoint|context (?:"[^"]*" )?(?:does not exist|not found)|docker: command not found|ENOENT.*docker/i.test(
    text,
  )
}

/** Single-quote a string for bash. */
export function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/**
 * The screen's own server in the container gives whoever reaches it a keyboard and a shell, and its port on this
 * machine is open to every account and every web page in a browser. So it only answers igor's proxy, which has this
 * password and checks who is asking (proxy.ts).
 */
export const STREAM_USER = 'igor'
/** what the proxy says it is, in the place of the page's origin it checked itself; no web page can have it */
export const STREAM_ORIGIN = 'http://igor.invalid'
let password: string | null = null
export function streamPassword(): string {
  if (password) return password
  password = readSecret('screen-password')
  if (!password || password.length < 32) writeSecret('screen-password', (password = randomBytes(32).toString('hex')))
  return password
}
export const streamAuthorization = () => `Basic ${Buffer.from(`${STREAM_USER}:${streamPassword()}`).toString('base64')}`

/** Environment variables set on the container (Selkies + linuxserver settings). */
export function containerEnv(): Record<string, string> {
  return {
    // uid of the desktop user abc. Verified 2026-12-06 (Colima 0.10.3, vz + virtiofs): virtiofs shows
    // every shared file as owned by whichever uid looks at it (abc, root and nobody all see their
    // own uid, even on the Mac's 0700 dirs and 0600 files of uid 501), and whatever the container
    // writes lands on the Mac as the Mac user (501:staff). So abc can read and write igor's folders
    // with any PUID; 1000 stays (GID 20 would be "dialout" on Debian, and changing PUID would make
    // the linuxserver init re-own the whole /config volume).
    PUID: '1000',
    PGID: '1000',
    TZ: ownerTimezone(),
    TITLE: 'igor',
    // the live view is served under igor's /computer/ path (proxied, same origin, behind Access)
    SUBFOLDER: '/computer/',
    // the agent's screen stays 1440x900 whatever device watches it (coordinates must not move)
    SELKIES_MANUAL_WIDTH: '1440',
    SELKIES_MANUAL_HEIGHT: '900',
    SELKIES_ENABLE_RESIZE: 'false',
    // nor does its scale: a phone's pixel ratio would otherwise change the desktop's DPI for everyone
    // and leave Chrome's window bigger than the screen
    SELKIES_SCALING_DPI: '96',
    SELKIES_USE_CSS_SCALING: 'true',
    SELKIES_AUDIO_ENABLED: 'false',
    SELKIES_MICROPHONE_ENABLED: 'false',
    // just the screen: no drawer of the streaming client's own (view-extras.ts adds what phones need)
    SELKIES_UI_SHOW_SIDEBAR: 'false',
    SELKIES_FILE_TRANSFERS: 'upload,download',
    SELKIES_ENABLE_CLIPBOARD: 'true',
    NO_GAMEPAD: 'true',
    NO_WEBCAM: 'true',
    START_DOCKER: 'false',
    SELKIES_ENABLE_BASIC_AUTH: 'true',
    CUSTOM_USER: STREAM_USER,
    SELKIES_ALLOWED_ORIGINS: STREAM_ORIGIN,
    // running programs for the one who watches, which nothing here needs
    SELKIES_COMMAND_ENABLED: 'false',
  }
}

/** The same for values that must not be on a command line: docker reads them from its own environment. */
export const containerSecrets = () => ({ PASSWORD: streamPassword() })

/** Named volumes of a computer container, derived from its name so two containers never share one. */
export function volumes(container: string) {
  return {
    /** home: logins, Chrome profile, /config/workspace, user installs (survives image upgrades) */
    config: `${container}-config`,
    /** npm/uv/pip caches; safe to wipe */
    cache: `${container}-cache`,
  }
}

export interface Bind {
  source: string
  target: string
  readonly: boolean
}

/**
 * Host folders bound into the computer. igor's agents/, shared/ and files/ at the same absolute
 * path (rw), so a path means the same file for the owner, igor and the agent; computer/runtime
 * read-only. Nothing else of igor's home: never secrets/, providers/, connectors/,
 * channels/, logs/, the db or settings.json.
 */
export function binds(): Bind[] {
  return [
    { source: paths.agents, target: paths.agents, readonly: false },
    { source: paths.shared, target: paths.shared, readonly: false },
    { source: paths.files, target: paths.files, readonly: false },
    { source: RUNTIME_DIR, target: RUNTIME_MOUNT, readonly: true },
  ]
}

/** a --mount value; fields holding a comma or quote are CSV-quoted (docker parses --mount as CSV) */
export function mountArg(fields: string[]): string {
  return fields.map((f) => (/[",]/.test(f) ? `"${f.replace(/"/g, '""')}"` : f)).join(',')
}

/**
 * Everything that shapes the container besides the image (`docker run` arguments without the
 * leading `run`, the config label and the image).
 */
export function containerShape(vmMemGiB = vmMemoryGiB()): string[] {
  const c = settings().computer
  const vol = volumes(c.container)
  const mem = containerMemory(vmMemGiB, c.memory)
  const args = [
    '-d',
    '--name',
    c.container,
    '--hostname',
    c.container,
    '--restart',
    'unless-stopped',
    '--shm-size',
    '2g',
    '--memory',
    mem,
    '--memory-swap',
    mem,
    '--pids-limit',
    '8192',
    // Chrome keeps its own sandbox (no --no-sandbox): it needs the syscalls default seccomp blocks
    '--security-opt',
    'seccomp=unconfined',
    '--log-opt',
    'max-size=10m',
    '--log-opt',
    'max-file=3',
    '-p',
    `127.0.0.1:${c.streamPort}:3000`,
    '--mount',
    mountArg(['type=volume', `source=${vol.config}`, 'target=/config']),
    '--mount',
    mountArg(['type=volume', `source=${vol.cache}`, 'target=/cache']),
    // session pidfiles, the takeover flag, status.json: empty after every restart, which is right
    '--tmpfs',
    '/run/igor:rw,nosuid,nodev,size=64m,mode=1777',
  ]
  for (const b of binds()) args.push('--mount', mountArg(['type=bind', `source=${b.source}`, `target=${b.target}`, ...(b.readonly ? ['readonly'] : [])]))
  for (const [k, v] of Object.entries(containerEnv())) args.push('-e', `${k}=${v}`)
  for (const [k, v] of Object.entries(containerSecrets())) {
    args.push('-e', k)
    // another value is another container
    args.push('--label', `igor.${k.toLowerCase()}=${createHash('sha256').update(v).digest('hex').slice(0, 12)}`)
  }
  return args
}

/** `docker run` arguments of the computer container (without the leading `run`) for `image`; docker's environment needs containerSecrets(). */
export function runArgs(image: string, vmMemGiB?: number): string[] {
  const shape = containerShape(vmMemGiB)
  return [...shape, '--label', `igor.config=${configHash(shape)}`, image]
}

/** Hash of everything that shapes the container besides the image, stored as a label: when the
 * code asks for a different shape, the container is recreated (the volumes stay). */
export function configHash(shape: string[] = containerShape()): string {
  return createHash('sha256').update(JSON.stringify(shape)).digest('hex').slice(0, 16)
}

/** The agent's working folder in the computer (on the /config volume: fast, and a stable cwd). */
export function workspaceDir(slug: string): string {
  return `${WORKSPACE}/${slug.replace(/[^A-Za-z0-9_-]/g, '') || 'agent'}`
}

/** Directory with the Dockerfile. */
export const IMAGE_DIR = path.join(paths.repo, 'computer')
