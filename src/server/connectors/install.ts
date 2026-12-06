// One-time downloads for connectors built on open-source helpers that igor doesn't ship (they're
// GPL-licensed, igor is MIT): the Set up button fetches a pinned commit from the project's own
// repository into ~/.igor/connectors/<id>/runtime and prepares it there. Everything here takes its
// folders and a command runner as arguments, so the decisions are tested without touching the
// network or the real home.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { errMsg } from './common'
import { childEnv, resolveBin, run as runProcess, type RunResult } from './proc'

export type Runner = (command: string, args: string[], opts: { cwd?: string; timeoutMs: number; signal?: AbortSignal }) => Promise<RunResult>
export type Progress = (step: string) => void

export const realRunner: Runner = (command, args, opts) => runProcess(command, args, { ...opts, env: childEnv() })

/** Run one step; a failed command becomes a plain message ending with the last lines it printed. */
export async function step(run: Runner, what: string, command: string, args: string[], opts: { cwd?: string; timeoutMs: number; signal?: AbortSignal }): Promise<RunResult> {
  let r: RunResult
  try {
    r = await run(command, args, opts)
  } catch (e) {
    throw new Error(`${what} didn't work: ${errMsg(e)}`)
  }
  if (r.code !== 0) {
    const tail = (r.stderr.trim() || r.stdout.trim()).split('\n').filter(Boolean).slice(-3).join(' ').slice(-400)
    throw new Error(`${what} didn't work${tail ? `: ${tail}` : '.'}`)
  }
  return r
}

/** Put exactly one commit of a git repository in `dir` (emptied first). */
export async function fetchCommit(run: Runner, git: string, url: string, commit: string, dir: string, signal?: AbortSignal) {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  await step(run, 'Preparing the download', git, ['init', '-q', dir], { timeoutMs: 30_000, signal })
  await step(run, 'Downloading', git, ['-C', dir, 'fetch', '-q', '--depth', '1', url, commit], { timeoutMs: 300_000, signal })
  await step(run, 'Unpacking', git, ['-C', dir, '-c', 'advice.detachedHead=false', 'checkout', '-q', 'FETCH_HEAD'], { timeoutMs: 60_000, signal })
  const head = (await step(run, 'Checking the download', git, ['-C', dir, 'rev-parse', 'HEAD'], { timeoutMs: 30_000, signal })).stdout.trim()
  if (head !== commit) throw new Error(`The download isn't the expected version (got ${head.slice(0, 12) || 'nothing'}, wanted ${commit.slice(0, 12)}).`)
}

/** git: the usual places (macOS has it with the Command Line Tools). */
export function findGit(): string {
  const git = resolveBin('git')
  if (!git) throw new Error('Setting this up needs git. Install the Command Line Tools (run `xcode-select --install` in Terminal) and try again.')
  return git
}

// ── small marker file: what's installed in a runtime folder ──
type Marker = Record<string, string>
const markerFile = (runtime: string) => path.join(runtime, 'installed.json')

export function readMarker(runtime: string): Marker {
  try {
    const v = JSON.parse(fs.readFileSync(markerFile(runtime), 'utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

function writeMarker(runtime: string, patch: Marker) {
  fs.mkdirSync(runtime, { recursive: true, mode: 0o700 })
  fs.writeFileSync(markerFile(runtime), JSON.stringify({ ...readMarker(runtime), ...patch }, null, 2) + '\n', { mode: 0o600 })
}

function clearMarker(runtime: string, key: string) {
  const m = readMarker(runtime)
  if (!(key in m)) return
  delete m[key]
  fs.writeFileSync(markerFile(runtime), JSON.stringify(m, null, 2) + '\n', { mode: 0o600 })
}

// ── Proton Pass: proton-pass-community-mcp (GPL-3.0-or-later), built from source ──
// 2.0.0 isn't published to npm, so this is the upstream commit igor was tested with (the build
// matches the package igor used to ship byte for byte).
export const PASS_MCP = {
  name: 'proton-pass-community-mcp',
  repo: 'https://github.com/hesreallyhim/proton-pass-community-mcp.git',
  commit: 'de1bb7ba4a20dc9495bfd6dc7f5bf987cd49cab1',
  version: '2.0.0',
}

export interface PassLayout {
  /** ~/.igor/connectors/pass/runtime */
  runtime: string
}

/** The folder of the MCP package to launch (it has dist/server.js), or null when it needs setting up. */
export function passPackage(l: PassLayout): string | null {
  const src = path.join(l.runtime, 'src')
  return readMarker(l.runtime).source === PASS_MCP.commit && fs.existsSync(path.join(src, 'dist', 'server.js')) ? src : null
}

/** Download the pinned commit, install its locked dependencies without running their scripts, build it, drop the build tools. */
export async function installPass(l: PassLayout, opts: { run: Runner; git: string; node: string; npm: string; progress: Progress; signal?: AbortSignal }) {
  const { run, node, npm, progress, signal } = opts
  const src = path.join(l.runtime, 'src')
  clearMarker(l.runtime, 'source')
  progress(`Downloading ${PASS_MCP.name}`)
  await fetchCommit(run, opts.git, PASS_MCP.repo, PASS_MCP.commit, src, signal)
  progress('Installing its packages')
  const quiet = ['--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error']
  await step(run, 'Installing its packages', npm, ['ci', ...quiet], { cwd: src, timeoutMs: 600_000, signal })
  progress('Building it')
  await step(run, 'Building it', node, [path.join('node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.json'], { cwd: src, timeoutMs: 300_000, signal })
  await step(run, 'Tidying up', npm, ['prune', '--omit=dev', ...quiet], { cwd: src, timeoutMs: 300_000, signal })
  if (!fs.existsSync(path.join(src, 'dist', 'server.js'))) throw new Error('The build finished but its server file is missing.')
  writeMarker(l.runtime, { source: PASS_MCP.commit })
}

/** npm: next to the node running igor, else the usual places. */
export function findNpm(): string {
  const beside = path.join(path.dirname(process.execPath), 'npm')
  if (fs.existsSync(beside)) return beside
  const npm = resolveBin('npm')
  if (!npm) throw new Error("Setting this up needs npm, which comes with Node.js, and it wasn't found.")
  return npm
}

// ── Find Hub: GoogleFindMyTools (GPL-3.0) in a Python virtual environment ──
// The latest upstream commit (the project has no releases); the copy igor used to ship matched it.
export const FIND_MY_TOOLS = {
  name: 'GoogleFindMyTools',
  repo: 'https://github.com/leonboe1/GoogleFindMyTools.git',
  commit: '660be5395702ff7f1a6174f4ec4c865a57c7b527',
}

export interface FindHubLayout {
  /** ~/.igor/connectors/findhub (credentials live here; the runtime goes in runtime/) */
  dir: string
  /** pinned Python packages (igor's list) */
  requirements: string
}

export interface FindHubRuntime {
  /** the venv's python, or null */
  python: string | null
  /** the GoogleFindMyTools checkout to import from, or null */
  source: string | null
}

const fhRuntime = (l: FindHubLayout) => path.join(l.dir, 'runtime')
const fhVenv = (l: FindHubLayout) => path.join(fhRuntime(l), 'venv')
const fhSource = (l: FindHubLayout) => path.join(fhRuntime(l), 'src')

export function findHubRuntime(l: FindHubLayout): FindHubRuntime {
  const marker = readMarker(fhRuntime(l))
  const venvPy = path.join(fhVenv(l), 'bin', 'python')
  const python = marker.venv && fs.existsSync(venvPy) ? venvPy : null
  const source = marker.source === FIND_MY_TOOLS.commit && fs.existsSync(path.join(fhSource(l), 'NovaApi')) ? fhSource(l) : null
  return { python, source }
}

/** What Set up still has to do. A working venv is kept as it is. */
export function findHubPlan(rt: FindHubRuntime): { source: boolean; venv: boolean } {
  return { source: !rt.source, venv: !rt.python }
}

/** Installed means it can run: with an existing venv the source alone is fetched on first use. */
export const findHubInstalled = (rt: FindHubRuntime) => rt.python !== null

export const requirementsHash = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16)

/** A Python 3.10+ to build the venv with: Homebrew's newest first, then whatever python3 is. */
export async function findPython(run: Runner, resolve: (name: string) => string | null = resolveBin): Promise<string> {
  const seen = new Set<string>()
  for (const name of ['python3.14', 'python3.13', 'python3.12', 'python3.11', 'python3.10', 'python3']) {
    const bin = resolve(name)
    if (!bin || seen.has(bin)) continue
    seen.add(bin)
    try {
      const r = await run(bin, ['-I', '-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], { timeoutMs: 30_000 })
      const [major, minor] = r.stdout.trim().split('.').map(Number)
      if (r.code === 0 && major === 3 && minor >= 10) return bin
    } catch {}
  }
  throw new Error('Find Hub needs Python 3.10 or newer. Install it (for example `brew install python`) and try again.')
}

/** Fetch whatever is missing: the pinned source, and a venv with the pinned packages. */
export async function installFindHub(
  l: FindHubLayout,
  opts: { run: Runner; git: string; python: () => Promise<string>; progress: Progress; signal?: AbortSignal; only?: 'source' },
) {
  const { run, progress, signal } = opts
  const plan = findHubPlan(findHubRuntime(l))
  if (plan.source) {
    clearMarker(fhRuntime(l), 'source')
    progress(`Downloading ${FIND_MY_TOOLS.name}`)
    await fetchCommit(run, opts.git, FIND_MY_TOOLS.repo, FIND_MY_TOOLS.commit, fhSource(l), signal)
    writeMarker(fhRuntime(l), { source: FIND_MY_TOOLS.commit })
  }
  if (plan.venv && opts.only !== 'source') {
    clearMarker(fhRuntime(l), 'venv')
    progress('Preparing Python')
    const python = await opts.python()
    const venv = fhVenv(l)
    fs.rmSync(venv, { recursive: true, force: true })
    await step(run, 'Preparing Python', python, ['-m', 'venv', venv], { timeoutMs: 120_000, signal })
    progress('Installing its Python packages')
    const py = path.join(venv, 'bin', 'python')
    await step(run, 'Installing its Python packages', py, ['-m', 'pip', 'install', '-q', '--disable-pip-version-check', '--no-input', '--require-virtualenv', '-r', l.requirements], {
      timeoutMs: 900_000,
      signal,
    })
    writeMarker(fhRuntime(l), { venv: requirementsHash(l.requirements) })
  }
}
