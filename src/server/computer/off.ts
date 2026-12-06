// Making sure the computer's VM is off when no server is there to do it: `igor stop` after a crash, or igor's
// own files were deleted under it (then there is no colima to ask).
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { paths, settings } from '../config'
import { colima, toolsMissing } from './docker'
import { readProfileConfig } from './vm'

/** The VM's process, found by igor's home in its command line: never somebody else's VM. */
export function vmProcesses(ps: string, vmHome = paths.vm): number[] {
  const homes = [vmHome]
  try {
    homes.push(fs.realpathSync(vmHome))
  } catch {}
  return ps
    .split('\n')
    .filter((line) => /\blimactl\S* hostagent /.test(line) && homes.some((h) => line.includes(`${h}/`)))
    .map((line) => Number(line.trim().split(/\s+/)[0]))
}

const running = () => vmProcesses(execFileSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }))

async function gone(ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (!running().length) return true
  return !running().length
}

/** True once the VM is off. Everything on it stays. */
export async function turnOffComputer(): Promise<boolean> {
  if (!running().length) return true
  const profile = settings().computer.colimaProfile
  if (!toolsMissing() && readProfileConfig(profile)) {
    await colima(['stop', profile], { timeoutMs: 60_000 })
    if (await gone(2_000)) return true
  }
  // what colima does in the end: Lima shuts the VM down when its process is interrupted
  for (const pid of running()) process.kill(pid, 'SIGINT')
  if (await gone(40_000)) return true
  for (const pid of running()) process.kill(pid, 'SIGKILL')
  return gone(5_000)
}
