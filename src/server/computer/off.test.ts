import assert from 'node:assert/strict'
import { test } from 'node:test'
import { limaProcesses } from './off'

test("only igor's own VM is ever ended, also when its folder is gone", () => {
  const ps = `
    1 /sbin/launchd
   11 /Applications/My igor.app/Contents/Resources/igor/bin/limactl hostagent --pidfile /h/vm/_lima/colima-igor/ha.pid --socket /h/vm/_lima/colima-igor/ha.sock colima-igor
   12 /opt/homebrew/bin/limactl usernet -p /private/h/vm/_lima/_networks/user-v2/usernet_user-v2.pid -e /h/vm/_lima/_networks/user-v2/user-v2_ep.sock
   13 ssh: /h/vm/_lima/colima-igor/ssh.sock [mux]
   14 limactl hostagent --pidfile /Users/a/.colima/_lima/colima/ha.pid colima
   15 limactl hostagent --pidfile /h2/vm/_lima/colima-igor/ha.pid colima-igor
   16 tail -f /h/vm/_lima/colima-igor/ha.stderr.log
   17 vim notes about limactl hostagent /h/vm/_lima/x
   18 ssh: /Users/a/.colima/_lima/colima/ssh.sock [mux]
`
  assert.deepEqual(limaProcesses(ps, ['/h/vm', '/private/h/vm']), { vm: [11], rest: [12, 13] })
  assert.deepEqual(limaProcesses(ps, ['/other/vm']), { vm: [], rest: [] })
})
