// Making sure the computer's VM is off when no server is there to do it: `igor stop` after a crash, or igor's
// own files were deleted under it (then there is no colima to ask, or no folder that says what runs).
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { paths, settings } from '../config'
import { colima, toolsMissing } from './docker'
import { readProfileConfig } from './vm'

const running = () => execFileSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

/** igor's VM folder by its names; found out now, while it is there */
const VM_HOMES = [...new Set([paths.vm, realVm()])]
function realVm() {
  try {
    return path.join(fs.realpathSync(paths.home), path.relative(paths.home, paths.vm))
  } catch {
    return paths.vm
  }
}

/**
 * Lima's processes of igor's own VM, never somebody else's: their command lines name the folder. Not from the notes
 * in that folder, which are gone when somebody threw it away while the VM runs.
 */
export function limaProcesses(ps = running(), homes = VM_HOMES): { vm: number[]; rest: number[] } {
  const found = { vm: [] as number[], rest: [] as number[] }
  for (const line of ps.split('\n')) {
    const [, pid, command] = /^\s*(\d+) (.*)$/.exec(line) ?? []
    if (!command || !homes.some((h) => command.includes(` ${h}/_lima/`))) continue
    const what = /^(?:.*\/)?limactl (hostagent|usernet) /.exec(command)?.[1]
    // the VM itself
    if (what === 'hostagent') found.vm.push(Number(pid))
    // its network, and the connection into it, which Lima leaves running when nobody asks it to stop the VM
    else if (what === 'usernet' || command.startsWith('ssh: ')) found.rest.push(Number(pid))
  }
  return found
}

const kill = (pids: number[], signal: NodeJS.Signals) => {
  for (const pid of pids) {
    try {
      process.kill(pid, signal)
    } catch {} // it ended by itself
  }
}

async function gone(ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (!limaProcesses().vm.length) return true
  return !limaProcesses().vm.length
}

/** True once the VM is off. Everything on it stays. */
export async function turnOffComputer(): Promise<boolean> {
  if (limaProcesses().vm.length) {
    const profile = settings().computer.colimaProfile
    if (!toolsMissing() && readProfileConfig(profile)) {
      await colima(['stop', profile], { timeoutMs: 60_000 })
      if (await gone(2_000)) return true
    }
    // what colima does in the end: Lima shuts the VM down when its process is interrupted
    kill(limaProcesses().vm, 'SIGINT')
    if (!(await gone(40_000))) kill(limaProcesses().vm, 'SIGKILL')
    if (!(await gone(5_000))) return false
  }
  kill(limaProcesses().rest, 'SIGTERM')
  return true
}
