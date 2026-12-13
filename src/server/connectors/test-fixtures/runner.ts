// For tests of what igor installs: commands that don't run.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Runner, Source } from '../install'
import type { RunResult } from '../proc'

export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'igor-install-'))
export const touch = (file: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '')
}

export interface Call {
  command: string
  args: string[]
  cwd?: string
}

/**
 * A fake runner and download: record everything and do what the real ones would leave behind (the
 * project's files, tsc → dist/server.js, venv → bin/python). `fail` makes the first matching call exit 1.
 */
export function fakeRunner(opts: { files: string[]; fail?: (c: Call) => boolean }) {
  const calls: Call[] = []
  let failed = false
  const download = async (src: Source, dir: string) => {
    calls.push({ command: 'download', args: [src.repo, src.commit] })
    for (const f of opts.files) touch(path.join(dir, f))
  }
  const run: Runner = async (command, args, o) => {
    const call = { command, args, cwd: o.cwd }
    calls.push(call)
    const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' })
    if (!failed && opts.fail?.(call)) {
      failed = true
      return { code: 1, stdout: '', stderr: 'npm ERR! network\nnpm ERR! could not reach the registry' }
    }
    if (args.some((a) => a.endsWith('tsc')) && o.cwd) touch(path.join(o.cwd, 'dist', 'server.js'))
    if (args[0] === '-m' && args[1] === 'venv') touch(path.join(args[2], 'bin', 'python'))
    return ok()
  }
  return { run, download, calls }
}

export const names = (calls: Call[]) => calls.map((c) => [path.basename(c.command), ...c.args.filter((a) => !a.startsWith('/') && !a.startsWith('--'))].slice(0, 3).join(' '))
