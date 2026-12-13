// GoogleFindMyTools (GPL-3.0) in a Python virtual environment. The latest upstream commit: the project has no releases.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { clearMarker, readMarker, step, writeMarker, type Download, type Runner } from '@server/connectors/install'
import { resolveBin } from '@server/connectors/proc'

export const FIND_MY_TOOLS = {
  name: 'GoogleFindMyTools',
  repo: 'leonboe1/GoogleFindMyTools',
  commit: '660be5395702ff7f1a6174f4ec4c865a57c7b527',
  tree: '1eeaf90307d8fcde832a887819b7d8fb54d62d2a',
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

/** What's still to do. A working venv is kept as it is. */
export function findHubPlan(rt: FindHubRuntime): { source: boolean; venv: boolean } {
  return { source: !rt.source, venv: !rt.python }
}

export const requirementsHash = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16)

/** A Python 3.10+ to build the venv with: Homebrew's newest first, then whatever python3 is. */
export async function findPython(run: Runner, resolve: (name: string) => string | null = resolveBin): Promise<string> {
  const seen = new Set<string>()
  for (const name of ['python3.14', 'python3.13', 'python3.12', 'python3.11', 'python3.10', 'python3']) {
    const bin = resolve(name)
    if (!bin || seen.has(bin)) continue
    seen.add(bin)
    try {
      // without Apple's developer tools this one only asks to install them
      if (bin === '/usr/bin/python3' && (await run('/usr/bin/xcode-select', ['-p'], { timeoutMs: 5_000 })).code !== 0) continue
      const r = await run(bin, ['-I', '-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], { timeoutMs: 30_000 })
      const [major, minor] = r.stdout.trim().split('.').map(Number)
      if (r.code === 0 && major === 3 && minor >= 10) return bin
    } catch {}
  }
  throw new Error('Find Hub needs Python 3.10 or newer. Install it (from python.org, for example) and try again.')
}

/** Fetch whatever is missing: the pinned source, and a venv with the pinned packages. */
export async function installFindHub(l: FindHubLayout, opts: { run: Runner; download: Download; python: () => Promise<string>; signal?: AbortSignal; only?: 'source' }) {
  const { run, signal } = opts
  const plan = findHubPlan(findHubRuntime(l))
  if (plan.source) {
    clearMarker(fhRuntime(l), 'source')
    await opts.download(FIND_MY_TOOLS, fhSource(l), signal)
    writeMarker(fhRuntime(l), { source: FIND_MY_TOOLS.commit })
  }
  if (plan.venv && opts.only !== 'source') {
    clearMarker(fhRuntime(l), 'venv')
    const python = await opts.python()
    const venv = fhVenv(l)
    fs.rmSync(venv, { recursive: true, force: true })
    await step(run, 'Preparing Python', python, ['-m', 'venv', venv], { timeoutMs: 120_000, signal })
    const py = path.join(venv, 'bin', 'python')
    await step(run, 'Installing its Python packages', py, ['-m', 'pip', 'install', '-q', '--disable-pip-version-check', '--no-input', '--require-virtualenv', '-r', l.requirements], {
      timeoutMs: 900_000,
      signal,
    })
    writeMarker(fhRuntime(l), { venv: requirementsHash(l.requirements) })
  }
}
