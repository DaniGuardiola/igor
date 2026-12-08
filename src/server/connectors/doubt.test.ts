// A connector isn't ready because its app is there: it has to let igor in.
import { makeServices } from '../threads/testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import net, { type AddressInfo } from 'node:net'
import { createConnectors } from './connectors'

/** anybody's: nobody gets as far as looking at it */
const CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIBVjCB/KADAgECAhQS5IU0of5Xrfz44pO/+OhiUlFu+TAKBggqhkjOPQQDAjAR
MQ8wDQYDVQQDDAZicmlkZ2UwHhcNMjYxMjA4MTkwNzU4WhcNMjYxMjA5MTkwNzU4
WjARMQ8wDQYDVQQDDAZicmlkZ2UwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQD
5jDzvm0k9J4J89in0WOUyTzRpIiANur+JG+mPYgN8Nuy1r1zRettndpTA3iMCi4c
kKPJklqTth0RCb47LtJtozIwMDAdBgNVHQ4EFgQU9GVg+BtYKD0Ci8IRtikfX8pm
40MwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNJADBGAiEA7kPI7Z1mAUzn
H4EqHxfv/BuBCAnj+ZwClqyUnF774XkCIQDNm6gAc8syhPwFtFyhUnazaLpwH1sG
OLLAQg1yJ11N3g==
-----END CERTIFICATE-----`

test('settings that don’t let igor in aren’t ready, and a quick look later doesn’t change that', async () => {
  const k = makeServices()
  const connectors = createConnectors(k.s)
  // something listens where Proton Mail Bridge should, and refuses everybody
  const bridge = net.createServer((c) => c.on('error', () => {}).end('* BYE no\r\n'))
  await new Promise<void>((r) => bridge.listen(0, '127.0.0.1', r))
  const port = String((bridge.address() as AddressInfo).port)
  const real = Date.now
  try {
    const saved = await connectors.saveSettings('mail', { host: '127.0.0.1', port, smtpPort: port, user: 'sam@example.com', password: 'wrong', certificate: CERTIFICATE })
    assert.equal(saved.state, 'error')
    assert.ok(saved.stateDetail)
    Date.now = () => real() + 5 * 60_000
    assert.equal((await connectors.list()).find((c) => c.id === 'mail')!.state, 'error')
  } finally {
    Date.now = real
    await connectors.stop()
    await k.dispose()
    await new Promise((r) => bridge.close(r))
  }
})
