// Making sure the computer's VM is off when no server is there to do it: `igor stop` after a crash, or igor's
// own files were deleted under it (then there is no colima to ask).
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { paths, settings } from '../config'
import { colima, toolsMissing } from './docker'
import { readProfileConfig } from './vm'

const programOf = (pid: number) => execFileSync('/bin/ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8' }).trim()

/** Lima's processes, by the notes it leaves in igor's own VM folder: never somebody else's VM. */
function limaProcesses(vmHome: string, isNote: (file: string) => boolean, program: (pid: number) => string): number[] {
  const lima = path.join(vmHome, '_lima')
  if (!fs.existsSync(lima)) return []
  return fs
    .globSync('{*,_networks/*}/*.pid', { cwd: lima })
    .filter((f) => isNote(path.basename(f)))
    .flatMap((file) => {
      try {
        const pid = Number(fs.readFileSync(path.join(lima, file), 'utf8'))
        // the note outlives a crash, and its number may be another program's by now
        return pid > 1 && path.basename(program(pid)) === 'limactl' ? [pid] : []
      } catch {
        return []
      }
    })
}

/** the VM itself */
export const vmProcesses = (vmHome = paths.vm, program = programOf) => limaProcesses(vmHome, (f) => f === 'ha.pid', program)
/** its network, which Lima leaves running when nobody asks it to stop the VM */
export const networkProcesses = (vmHome = paths.vm, program = programOf) => limaProcesses(vmHome, (f) => f.startsWith('usernet'), program)

async function gone(ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (!vmProcesses().length) return true
  return !vmProcesses().length
}

/** True once the VM is off. Everything on it stays. */
export async function turnOffComputer(): Promise<boolean> {
  if (!vmProcesses().length) return true
  const profile = settings().computer.colimaProfile
  if (!toolsMissing() && readProfileConfig(profile)) {
    await colima(['stop', profile], { timeoutMs: 60_000 })
    if (await gone(2_000)) return true
  }
  // what colima does in the end: Lima shuts the VM down when its process is interrupted
  for (const pid of vmProcesses()) process.kill(pid, 'SIGINT')
  if (!(await gone(40_000))) for (const pid of vmProcesses()) process.kill(pid, 'SIGKILL')
  if (!(await gone(5_000))) return false
  for (const pid of networkProcesses()) process.kill(pid, 'SIGTERM')
  return true
}
