// Codex runs inside igor's computer. This is the TanStack sandbox provider the Codex adapter spawns
// through: every command becomes `docker exec -i … igor-run <session> bash -c …` in the computer
// container (its own process group there, stopped with `igor-run --kill <session>`, because killing
// the docker client on the Mac leaves the process inside running). It is named "docker" like
// TanStack's own Docker provider, but the tool bridge is provisioned by `withLoopbackBridge` below,
// so the adapter's per-provider host routing (host.docker.internal + a 0.0.0.0 bind) never applies.
import type { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { defineChatMiddleware } from '@tanstack/ai'
import {
  createExecBackedGit,
  provideToolBridgeProvisioner,
  startHostToolBridge,
  UnsupportedCapabilityError,
  type ExecResult,
  type ProcessOptions,
  type SandboxCapabilities,
  type SandboxGit,
  type SandboxHandle,
  type SandboxProvider,
  type SpawnHandle,
  type ToolBridgeProvisioner,
} from '@tanstack/ai-sandbox'
import { IGOR_RUN, killSession, RUNTIME_MOUNT, shq, spawnExec } from '../computer/docker'
import { redact } from '../log'

/** Codex's home in the computer: its sessions and model cache, on the /config volume. (No login: see chatgpt-relay.ts.) */
export const CODEX_HOME = '/config/.codex'
/** The image's own Codex: the one that runs when igor installed none (and the old runtime has no igor-harness yet) */
export const CODEX_BIN = '/usr/local/bin/codex'

/**
 * How the adapter's shell command starts Codex: the version igor chose (computer/runtime/igor-harness), never a copy an
 * agent installed into ~/.local/bin. `override`: a path of its own (tests).
 */
export const codexCommand = (override?: string) => (override ? shq(override) : `"$(${RUNTIME_MOUNT}/igor-harness bin codex 2>/dev/null || echo ${CODEX_BIN})"`)

/**
 * How the computer reaches the Mac's loopback. Colima (vz) forwards this address to the Mac's
 * 127.0.0.1, so a bridge bound to loopback only is reachable from the container and from nothing
 * else on the network. Verified 2026-12-06 from a container on Colima's default bridge network:
 * host.lima.internal, 192.168.5.2 and host.docker.internal all resolve to the same forwarder and
 * reach a server listening on the Mac's 127.0.0.1 only. host.lima.internal is Lima's documented name.
 */
export const BRIDGE_HOST = 'host.lima.internal'
/** The only address the tool bridge ever listens on. */
export const BRIDGE_BIND = '127.0.0.1'
/** Env var that carries the bridge's bearer into the computer (by name only, never in an argv). */
export const BRIDGE_TOKEN_ENV = 'IGOR_BRIDGE_TOKEN'
/** The same for the turn's key to the model relay. */
export const RELAY_KEY_ENV = 'IGOR_CHATGPT_KEY'

type StartBridge = typeof startHostToolBridge

/**
 * The tool bridge for Codex in the computer: TanStack's host bridge (per-run bearer), listening on
 * the Mac's loopback only and advertised to the container at BRIDGE_HOST. Our values go last so
 * nothing the adapter passes can widen the bind.
 */
export function loopbackBridgeProvisioner(start: StartBridge = startHostToolBridge): ToolBridgeProvisioner {
  return {
    provision(tools, options) {
      const { provider: _provider, ...core } = options
      return start(tools, { ...core, hostForSandbox: BRIDGE_HOST, bindAddress: BRIDGE_BIND })
    },
  }
}

/** chat() middleware: use the loopback bridge (add it after withSandbox). */
export const withLoopbackBridge = defineChatMiddleware({
  name: 'igor-loopback-bridge',
  setup(ctx) {
    provideToolBridgeProvisioner(ctx, loopbackBridgeProvisioner())
  },
})

/**
 * The adapter writes the bridge bearer into Codex's command line as an `http_headers` override. Swap
 * it for `bearer_token_env_var` and hand the token over as an environment variable instead, so it is
 * in no argv on the Mac (the docker client) nor in the computer (`ps`).
 */
export function hideBearer(command: string): { command: string; secretEnv: Record<string, string> } {
  const re = /'mcp_servers\.([A-Za-z0-9_-]+)\.http_headers=\{ "Authorization" = "Bearer ([A-Za-z0-9._~+/=-]+)" \}'/
  const m = command.match(re)
  if (!m) return { command, secretEnv: {} }
  return {
    command: command.replace(re, `'mcp_servers.${m[1]}.bearer_token_env_var="${BRIDGE_TOKEN_ENV}"'`),
    secretEnv: { [BRIDGE_TOKEN_ENV]: m[2] },
  }
}

/** igor-run's argv for a shell command run in `cwd` (created first: the workspace may be new). */
export function harnessArgv(session: string, cwd: string, command: string): string[] {
  return [IGOR_RUN, session, 'bash', '-c', `mkdir -p -- ${shq(cwd)} && cd -- ${shq(cwd)} && ${command}`]
}

/** igor-run session names: letters, digits, dot, dash, underscore; at most 128. */
export function sessionName(...parts: string[]): string {
  const s = parts
    .join('-')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 100)
  return s || 'codex'
}

export interface ComputerProcessDeps {
  /** start `argv` in the computer with piped stdio; secretEnv values never go on a command line */
  spawn(argv: string[], o: { env: Record<string, string>; secretEnv: Record<string, string> }): ChildProcess
  /** `igor-run --kill <session>` */
  kill(session: string): Promise<unknown>
}

export const computerProcesses: ComputerProcessDeps = {
  spawn: (argv, o) => spawnExec(argv, { cwd: '/config', env: o.env, secretEnv: o.secretEnv }),
  kill: (session) => killSession(session),
}

export interface DockerSandboxOptions {
  /** igor-run session of the harness (one per thread); helper commands get suffixed names */
  session: string
  /** default working directory in the computer */
  cwd: string
  /** environment of every command (on top of the image's own ENV) */
  env?: Record<string, string>
  /** the same for what mustn't be on a command line */
  secretEnv?: Record<string, string>
  deps?: ComputerProcessDeps
}

export const DOCKER_CAPS: SandboxCapabilities = {
  fs: true,
  exec: true,
  env: true,
  ports: false,
  backgroundProcesses: true,
  writableStdin: true,
  killableProcesses: true,
  snapshots: false,
  networkPolicy: false,
  durableFilesystem: true,
  fork: false,
}

async function* lines(src: AsyncIterable<string>): AsyncIterable<string> {
  let buf = ''
  for await (const chunk of src) {
    buf += chunk
    const cut = buf.lastIndexOf('\n')
    if (cut < 0) continue
    yield buf.slice(0, cut + 1)
    buf = buf.slice(cut + 1)
  }
  if (buf) yield buf
}

/** Codex says so on every try to connect again, and the adapter takes the first for the end of the turn. */
const RECONNECTING = /^\{(?=.*"type":"error").*"message":"Reconnecting\.\.\. \d+\/\d+/

async function* withoutReconnects(src: AsyncIterable<string>): AsyncIterable<string> {
  for await (const block of lines(src)) {
    const kept = block
      .split('\n')
      .filter((l) => !RECONNECTING.test(l))
      .join('\n')
    if (kept) yield kept
  }
}

class ComputerHandle implements SandboxHandle {
  readonly provider = 'docker'
  readonly capabilities = DOCKER_CAPS
  readonly id: string
  readonly workspaceRoot: string
  readonly git: SandboxGit
  private vars: Record<string, string>
  private helpers = 0

  constructor(
    private o: DockerSandboxOptions,
    extraEnv: Record<string, string> = {},
  ) {
    this.id = o.session
    this.workspaceRoot = o.cwd
    this.vars = { ...o.env, ...extraEnv }
    this.git = createExecBackedGit(this.process, o.cwd)
  }

  private get deps() {
    return this.o.deps ?? computerProcesses
  }

  private start(session: string, command: string, opts: ProcessOptions = {}): SpawnHandle {
    const { command: cmd, secretEnv: bridge } = hideBearer(command)
    const secretEnv = { ...this.o.secretEnv, ...bridge }
    const secrets = Object.values(secretEnv)
    const child = this.deps.spawn(harnessArgv(session, opts.cwd ?? this.o.cwd, cmd), { env: { ...this.vars, ...opts.env }, secretEnv })
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdin?.on('error', () => {})
    const exited = new Promise<number>((resolve) => {
      child.once('error', () => resolve(127))
      child.once('close', (code, signal) => resolve(code ?? (signal ? 128 + 15 : 1)))
    })
    let killed = false
    const kill = async () => {
      if (killed) return
      killed = true
      // the process in the computer first (the docker client dying doesn't stop it), then the client
      await this.deps.kill(session).catch(() => {})
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        try {
          process.kill(-child.pid, 'SIGTERM')
        } catch {
          child.kill('SIGTERM')
        }
      }
    }
    const signal = opts.signal
    if (signal) {
      const onAbort = () => void kill()
      if (signal.aborted) onAbort()
      else {
        signal.addEventListener('abort', onAbort, { once: true })
        void exited.then(() => signal.removeEventListener('abort', onAbort))
      }
    }
    const stderr = (async function* () {
      if (!child.stderr) return
      for await (const l of lines(child.stderr as AsyncIterable<string>)) yield redact(l, secrets)
    })()
    return {
      pid: child.pid ?? -1,
      stdout: (child.stdout as AsyncIterable<string> | null) ?? (async function* () {})(),
      stderr,
      stdin: {
        write: (data) =>
          new Promise<void>((resolve, reject) => {
            if (!child.stdin) return resolve()
            child.stdin.write(data, (e) => (e ? reject(e) : resolve()))
          }),
        end: () =>
          new Promise<void>((resolve) => {
            if (!child.stdin) return resolve()
            child.stdin.end(() => resolve())
          }),
      },
      wait: () => exited,
      kill: () => kill(),
    }
  }

  private async run(command: string, opts: ProcessOptions & { input?: string } = {}): Promise<ExecResult> {
    const session = `${this.o.session}-x${(++this.helpers).toString(36)}${randomBytes(2).toString('hex')}`
    const h = this.start(session, command, opts)
    if (opts.input !== undefined) await h.stdin.write(opts.input).catch(() => {})
    await h.stdin.end()
    const collect = async (src: AsyncIterable<string>) => {
      let s = ''
      for await (const c of src) s += c
      return s
    }
    const [stdout, stderr, exitCode] = await Promise.all([collect(h.stdout), collect(h.stderr), h.wait()])
    return { stdout, stderr, exitCode }
  }

  readonly process = {
    exec: (command: string, opts?: ProcessOptions): Promise<ExecResult> => {
      // withSandbox records a git baseline of its virtual root, which igor doesn't use: answer it
      // here instead of paying a docker exec before every turn
      if (command === 'git rev-parse HEAD' && (opts?.cwd ?? '/workspace') === '/workspace') return Promise.resolve({ stdout: '', stderr: 'no workspace repository', exitCode: 128 })
      return this.run(command, opts)
    },
    spawn: async (command: string, opts?: ProcessOptions): Promise<SpawnHandle> => {
      const h = this.start(this.o.session, command, opts)
      return { ...h, stdout: withoutReconnects(h.stdout) }
    },
  }

  private async sh(script: string, args: string[], input?: string, options?: { signal?: AbortSignal }): Promise<ExecResult> {
    if (options?.signal?.aborted) throw options.signal.reason ?? new Error('aborted')
    const r = await this.run(`bash -c ${shq(script)} _ ${args.map(shq).join(' ')}`, { input, cwd: this.o.cwd, signal: options?.signal })
    return r
  }

  private async must(script: string, args: string[], input?: string, options?: { signal?: AbortSignal }): Promise<string> {
    const r = await this.sh(script, args, input, options)
    if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `exit code ${r.exitCode}`)
    return r.stdout
  }

  readonly fs = {
    read: (p: string, o?: { signal?: AbortSignal }) => this.must('cat -- "$1"', [p], undefined, o),
    readBytes: async (p: string, o?: { signal?: AbortSignal }) => new Uint8Array(Buffer.from(await this.must('base64 < "$1" | tr -d "\\n"', [p], undefined, o), 'base64')),
    write: async (p: string, data: string | Uint8Array, o?: { signal?: AbortSignal }) => {
      const b64 = Buffer.from(typeof data === 'string' ? Buffer.from(data, 'utf8') : data).toString('base64')
      await this.must('mkdir -p -- "$(dirname -- "$1")" && base64 -d > "$1"', [p], b64, o)
    },
    list: async (p: string, o?: { signal?: AbortSignal }) => {
      const out = await this.must(
        '[ -d "$1" ] || { echo "not a directory: $1" >&2; exit 1; }; for f in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$f" ] || [ -L "$f" ] || continue; if [ -d "$f" ] && [ ! -L "$f" ]; then printf "d\\t%s\\n" "$f"; else printf "f\\t%s\\n" "$f"; fi; done',
        [p.replace(/\/+$/, '') || '/'],
        undefined,
        o,
      )
      return out
        .split('\n')
        .filter(Boolean)
        .map((l) => {
          const [t, full] = [l.slice(0, l.indexOf('\t')), l.slice(l.indexOf('\t') + 1)]
          return { name: full.slice(full.lastIndexOf('/') + 1), path: full, type: t === 'd' ? ('dir' as const) : ('file' as const) }
        })
    },
    mkdir: async (p: string, o?: { signal?: AbortSignal }) => void (await this.must('mkdir -p -- "$1"', [p], undefined, o)),
    remove: async (p: string, o?: { signal?: AbortSignal }) => void (await this.must('rm -rf -- "$1"', [p], undefined, o)),
    rename: async (from: string, to: string, o?: { signal?: AbortSignal }) => void (await this.must('mv -f -- "$1" "$2"', [from, to], undefined, o)),
    exists: async (p: string, o?: { signal?: AbortSignal }) => (await this.sh('test -e "$1"', [p], undefined, o)).exitCode === 0,
  }

  readonly ports = {
    connect: (): Promise<never> => Promise.reject(new UnsupportedCapabilityError('docker', 'ports')),
  }

  readonly env = {
    set: async (vars: Record<string, string>) => {
      Object.assign(this.vars, vars)
    },
  }

  async destroy() {
    // the computer is permanent and the harness already exited (an abort kills it): nothing to do,
    // and no docker exec at the end of every turn
  }
}

/**
 * The computer as a TanStack sandbox for one Codex session. create/resume hand out a handle at once
 * (no container to make: the computer is always there), so a turn starts with a single docker exec.
 */
export function dockerSandbox(o: DockerSandboxOptions): SandboxProvider {
  return {
    name: 'docker',
    capabilities: () => DOCKER_CAPS,
    create: async (input) => new ComputerHandle(o, input.env),
    resume: async () => new ComputerHandle(o),
    destroy: async () => {},
  }
}
