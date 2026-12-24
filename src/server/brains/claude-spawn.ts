// How Claude Code runs inside igor's computer: the in-container command (through igor-run, so it can
// be stopped for sure), the environment translated for the container, and the owner's API key, if they
// use one, passed by name only. Pure functions: claude.ts does the spawning.
import { randomBytes } from 'node:crypto'
import { IGOR_RUN, RUNTIME_MOUNT, USER } from '../computer/docker'

/** what the SDK is told to run: only its flags are kept, and igor-run maps a bare `claude` to the version igor chose */
export const CLAUDE_IN_COMPUTER = '/usr/local/bin/claude'
/**
 * Claude Code as igor chose it (computer/runtime/igor-harness), for a command of its own. The image's while the computer still
 * has the runtime from before igor-harness (it's recreated in a quiet moment).
 */
export const CLAUDE_COMMAND = ['sh', '-c', `h=${RUNTIME_MOUNT}/igor-harness; [ -x "$h" ] && exec "$h" exec claude "$@"; exec ${CLAUDE_IN_COMPUTER} "$@"`, 'claude']
export const CLAUDE_CONFIG_DIR = '/config/.claude'
export const KEY_ENV = 'ANTHROPIC_API_KEY'

/**
 * Never passed into the computer: the Mac's own paths and identity, and anything that would make Claude
 * Code use another account (or another server) than the one the owner signed in with there.
 */
const DROP = new Set([
  'HOME',
  'PATH',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'SHELL',
  'PWD',
  'OLDPWD',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR',
  'CLAUDE_CODE_CUSTOM_OAUTH_URL',
  'CLAUDE_CODE_SIMPLE',
])
const dropped = (name: string) => DROP.has(name) || /^(?:ANTHROPIC_|CLAUDE_CODE_OAUTH_|CLAUDE_CODE_USE_)/.test(name)

/**
 * The igor-run session name of one Claude process: unique per process, so stopping an old one can
 * never hit its successor. `igor-run --kill-all` at startup sweeps any that a crash left behind.
 */
export function claudeSessionName(threadId: string, suffix = randomBytes(3).toString('hex')): string {
  const t = threadId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'thread'
  return `claude-${t}-${suffix}`
}

/** The environment Claude Code gets in the computer: the SDK's and igor's knobs, the container's own paths. */
export function containerEnv(sdkEnv: Record<string, string | undefined>, o: { tz: string; browserSession: string }): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(sdkEnv)) if (v !== undefined && !dropped(k)) env[k] = v
  return {
    ...env,
    HOME: '/config',
    USER,
    LOGNAME: USER,
    CLAUDE_CONFIG_DIR,
    DISPLAY: ':1',
    XAUTHORITY: '/config/.XDG/Xauthority',
    LANG: 'en_US.UTF-8',
    // the image's base sets VIRTUAL_ENV=/lsiopy (the stream's private Python); never target it
    VIRTUAL_ENV: '',
    TZ: o.tz,
    // the agent's own tabs in the shared Chrome (the `browser` wrapper reads it)
    AGENT_BROWSER_SESSION: o.browserSession,
  }
}

export interface ClaudeExec {
  /** the command inside the container */
  argv: string[]
  cwd: string
  /** plain variables (docker `-e NAME=value`) */
  env: Record<string, string>
  /** by name only (docker `-e NAME`, value in the docker CLI's own environment) */
  secretEnv: Record<string, string>
}

/**
 * What to run in the computer for the SDK's spawn request. The SDK asks for its executable (our
 * CLAUDE_IN_COMPUTER) or, for a script, `node <script>`: either way only the flags are kept, and the
 * `claude` igor chose runs them under igor-run.
 */
export function claudeExec(
  spawn: { command: string; args: string[]; env: Record<string, string | undefined> },
  o: { session: string; cwd: string; key: string | null; tz: string; browserSession: string },
): ClaudeExec {
  let args = [...spawn.args]
  if (args.length && (args[0] === CLAUDE_IN_COMPUTER || /\.(?:c|m)?js$/.test(args[0]))) args = args.slice(1)
  return {
    argv: [IGOR_RUN, o.session, 'claude', ...args],
    cwd: o.cwd,
    env: containerEnv(spawn.env, { tz: o.tz, browserSession: o.browserSession }),
    secretEnv: o.key ? { [KEY_ENV]: o.key } : {},
  }
}

/** Removes anything token-like from text that may be logged or shown (stderr tails, sign-in output). */
export function redactTokens(text: string, ...secrets: (string | null | undefined)[]): string {
  let t = text.replace(/sk-ant-[A-Za-z0-9_-]{8,}/g, 'sk-ant-[redacted]')
  for (const s of secrets) if (s && s.length >= 8) t = t.split(s).join('[redacted]')
  return t
}

/** how much of a process's stderr is kept for errors and logs */
export const STDERR_KEEP = 4_000
/** kept on top of it and dropped after redaction: a token cut by the window's start can't be recognised */
export const STDERR_MARGIN = 512

/** the next raw stderr window (redact only when reading it: see `stderrText`) */
export const appendStderr = (raw: string, chunk: string) => (raw + chunk).slice(-(STDERR_KEEP + STDERR_MARGIN))

/**
 * The stderr window as it may be logged or shown. Redacted as a whole on every read: redacting each
 * chunk as it came would miss a token split over two chunks.
 */
export function stderrText(raw: string, ...secrets: (string | null | undefined)[]): string {
  const t = redactTokens(raw, ...secrets)
  return raw.length > STDERR_KEEP ? t.slice(STDERR_MARGIN) : t
}
