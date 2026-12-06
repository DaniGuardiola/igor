// The connection to Proton Mail Bridge, against a stand-in for it: an address instead of a name, STARTTLS, and a
// certificate that only igor was told to trust.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { imapClient } from './mail'

function certificate(dir: string, name: string, altName: string) {
  const at = (ext: string) => path.join(dir, `${name}.${ext}`)
  const args = ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=bridge', '-addext', `subjectAltName=${altName}`]
  execFileSync('openssl', [...args, '-keyout', at('key'), '-out', at('pem')], { stdio: 'ignore' })
  return { key: fs.readFileSync(at('key'), 'utf8'), cert: fs.readFileSync(at('pem'), 'utf8') }
}

/** Just enough IMAP to sign in and out. */
function bridge(c: { key: string; cert: string }) {
  const answer = (socket: net.Socket, upgrade?: () => void) => {
    socket.on('error', () => {})
    socket.on('data', (d) => {
      for (const line of d.toString().split('\r\n').filter(Boolean)) {
        const [tag, command] = line.split(' ')
        if (command === 'CAPABILITY') socket.write(`* CAPABILITY IMAP4rev1${upgrade ? ' STARTTLS' : ''}\r\n`)
        socket.write(`${tag} OK done\r\n`)
        if (command !== 'STARTTLS' || !upgrade) continue
        socket.removeAllListeners('data')
        upgrade()
      }
    })
  }
  const server = net.createServer((socket) => {
    answer(socket, () => answer(new tls.TLSSocket(socket, { isServer: true, ...c })))
    socket.write('* OK ready\r\n')
  })
  return new Promise<{ port: number; close(): void }>((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as net.AddressInfo).port, close: () => server.close() })))
}

test('Bridge is reached at its address, and only with a certificate for it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-mail-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const connect = async (altName: string) => {
    const c = certificate(dir, altName.replace(/\W/g, ''), altName)
    const server = await bridge(c)
    const client = imapClient({ host: '127.0.0.1', port: server.port, smtpPort: 0, user: 'me@example.org', password: 'x', certificate: c.cert })
    try {
      await client.connect()
      return client.usable && client.secureConnection
    } finally {
      client.close()
      server.close()
    }
  }
  assert.equal(await connect('IP:127.0.0.1'), true)
  await assert.rejects(connect('DNS:localhost'), /certificate/)
})
