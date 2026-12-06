import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { networkProcesses, vmProcesses } from './off'

test("only igor's own VM is ever ended, and only while its number is still Lima's", () => {
  const vm = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-vm-'))
  const note = (file: string, text: string) => {
    fs.mkdirSync(path.join(vm, '_lima', path.dirname(file)), { recursive: true })
    fs.writeFileSync(path.join(vm, '_lima', file), text)
  }
  const program = (pid: number) => {
    if (pid === 13) throw new Error('no such process')
    return pid === 12 ? '/usr/bin/something' : '/Applications/My igor.app/limactl'
  }
  assert.deepEqual(vmProcesses(vm, program), [])
  note('colima-igor/ha.pid', '11\n')
  note('colima-igor/vz.pid', '21\n')
  note('reused/ha.pid', '12')
  note('dead/ha.pid', '13')
  note('broken/ha.pid', '')
  note('_networks/user-v2/usernet_user-v2.pid', '14')
  assert.deepEqual(vmProcesses(vm, program), [11])
  assert.deepEqual(networkProcesses(vm, program), [14])
})
