// Proton Mail through Proton Mail Bridge, against a stand-in for it (IMAP and SMTP with a certificate of its own) and for
// what the Mac says about running programs.
import { makeServices } from '@server/threads/testkit'
import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import type { ConnectorInfo } from '@shared/types'
import { apps } from '@server/open-browser'
import type { ConnectorsService } from '@server/services'
import { findBridge, mac } from './bridge'
import { readValues, ready } from '@server/connectors/common'
import { createConnectors } from '@server/connectors/connectors'
import { mail } from '.'
import { imapClient, mailbox, type Place } from './box'
import { mailServer } from '../email/testkit'

interface Cert {
  key: string
  cert: string
}

const real = { run: mac.run, ...apps, now: Date.now }
let dir = ''
let first: Cert
let second: Cert
let password = 'right'
let logins = 0
let sent = ''

function certificate(altName: string): Cert {
  const at = (ext: string) => path.join(dir, `c.${ext}`)
  const args = ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=bridge', '-addext', `subjectAltName=${altName}`]
  execFileSync('openssl', [...args, '-keyout', at('key'), '-out', at('pem')], { stdio: 'ignore' })
  return { key: fs.readFileSync(at('key'), 'utf8'), cert: fs.readFileSync(at('pem'), 'utf8') }
}

/** Lines in, answers out; after `upgrade` the same again inside TLS. */
function talk(s: net.Socket, c: Cert | null, answer: (line: string, secure: boolean) => string | 'upgrade') {
  let rest = ''
  const data = (d: Buffer) => {
    rest += d.toString()
    for (let i = rest.indexOf('\r\n'); i >= 0; i = rest.indexOf('\r\n')) {
      const line = rest.slice(0, i)
      rest = rest.slice(i + 2)
      const a = answer(line, !c)
      if (a !== 'upgrade') s.write(a)
      else {
        s.off('data', data)
        s.write(line === 'STARTTLS' ? '220 go\r\n' : `${line.split(' ')[0]} OK go\r\n`)
        const inside = new tls.TLSSocket(s, { isServer: true, ...c! })
        s.emit('inside', inside)
        talk(inside, null, answer)
        return
      }
    }
  }
  s.on('error', () => {}).on('data', data)
}

const imap = (line: string, secure: boolean): string => {
  const [tag, command, ...args] = line.split(' ')
  if (command === 'STARTTLS') return 'upgrade'
  if (command === 'CAPABILITY') return `* CAPABILITY IMAP4rev1${secure ? '' : ' STARTTLS'}\r\n${tag} OK done\r\n`
  if (command === 'LOGIN') {
    logins++
    return args[0].replace(/"/g, '') === 'sam@example.com' && args[1].replace(/"/g, '') === password ? `${tag} OK in\r\n` : `${tag} NO no such user\r\n`
  }
  if (command === 'LIST') return `* LIST (\\All) "/" "Alle Post"\r\n* LIST () "/" "INBOX"\r\n${tag} OK done\r\n`
  if (command === 'EXAMINE') return `* 0 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n* OK [UIDNEXT 5] ok\r\n${tag} OK [READ-ONLY] ${args.join(' ')}\r\n`
  return `${tag} OK done\r\n`
}

let body = false
const smtp = (line: string, secure: boolean): string => {
  if (body) {
    sent += `${line}\n`
    if (line !== '.') return ''
    body = false
    return '250 taken\r\n'
  }
  if (line === 'STARTTLS') return 'upgrade'
  if (line.startsWith('EHLO')) return `250-bridge\r\n250 ${secure ? 'AUTH PLAIN' : 'STARTTLS'}\r\n`
  if (line.startsWith('AUTH')) return Buffer.from(line.split(' ')[2], 'base64').toString() === `\0sam@example.com\0${password}` ? '235 in\r\n' : '535 no\r\n'
  if (line === 'DATA') {
    body = true
    return '354 go on\r\n'
  }
  return '250 ok\r\n'
}

/** Bridge, listening as lsof would say it. `ssl`: TLS from the start. */
async function bridge(c: Cert, ssl = false) {
  const open = new Set<net.Socket>()
  const server = (hello: string, answer: typeof imap) => {
    const greet = (s: net.Socket) => {
      open.add(s.on('inside', (x: net.Socket) => open.add(x)))
      talk(s, ssl ? null : c, answer)
      s.write(hello)
    }
    return ssl ? tls.createServer(c, greet).on('tlsClientError', () => {}) : net.createServer(greet)
  }
  const all = [net.createServer((s) => s.on('error', () => {}).end('\0')), server('220 127.0.0.1 ESMTP Service Ready\r\n', smtp), server('* OK Proton Mail Bridge\r\n', imap)]
  for (const s of all) await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  return {
    ports: all.map((s) => (s.address() as AddressInfo).port),
    close() {
      for (const s of open) s.destroy()
      return Promise.all(all.map((s) => new Promise((r) => s.close(r))))
    },
  }
}

let running: Awaited<ReturnType<typeof bridge>> | null = null
/** it has no internet: only a port that isn't for mail is open */
let offline = false
let installed = true
let signed = true
let opened = 0
const start = async (c = first, ssl = false) => void (running = await bridge(c, ssl))
const quit = async () => {
  await running?.close()
  running = null
}

let k: ReturnType<typeof makeServices>
let connectors: ConnectorsService

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-mail-'))
  first = certificate('IP:127.0.0.1')
  second = certificate('IP:127.0.0.1')
  mac.run = async (file, args) => {
    if (file.endsWith('lsof'))
      return {
        ok: !!running,
        out: running
          ? `p41\n${running.ports
              .slice(0, offline ? 1 : 3)
              .map((p) => `f1\nn127.0.0.1:${p}\n`)
              .join('')}`
          : '',
      }
    assert.equal(args.at(-1), '41')
    return { ok: signed, out: '' }
  }
  apps.installed = async () => installed
  apps.open = async () => !!++opened
  k = makeServices()
  connectors = createConnectors(k.s)
})

after(async () => {
  await connectors.stop()
  await k.dispose()
  await quit()
  mac.run = real.run
  Object.assign(apps, { open: real.open, installed: real.installed })
  fs.rmSync(dir, { recursive: true, force: true })
})

beforeEach(async () => {
  await connectors.disconnect('mail')
  await quit()
  offline = false
  installed = signed = true
  password = 'right'
  logins = opened = 0
  sent = ''
})

const until = async (ok: (d: ConnectorInfo) => boolean) => {
  for (let i = 0; i < 400; i++) {
    const d = (await connectors.get('mail'))!
    if (ok(d)) return d
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`it never got there: ${JSON.stringify(await connectors.get('mail'))}`)
}
const step = (title: string) => until((d) => d.link!.step?.title === title && d.link!.step.kind !== 'working').then((d) => d.link!.step!)
const answer = async (user: string, pass: string) => connectors.answerConnect('mail', (await step('Connect your mailbox')).n, { user, password: pass })
const connected = async () => {
  await connectors.connect('mail', 'http://localhost:7420')
  await answer('sam@example.com', 'right')
  return until((d) => d.state === 'ready' && !d.link!.step)
}

test('each thing in the way is a step of its own, and a wrong password asks again', async () => {
  installed = false
  await connectors.connect('mail', 'http://localhost:7420')
  assert.equal((await step('Get Proton Mail Bridge')).action?.url, 'https://proton.me/mail/bridge')
  installed = true
  await connectors.actConnect('mail', (await step('Open Proton Mail Bridge')).n)
  assert.equal(opened, 1)
  offline = true
  await start()
  await step('Waiting for Bridge')
  offline = false
  await answer('sam@example.com', 'wrong')
  const again = await until((d) => !!d.link!.step?.error)
  assert.match(again.link!.step!.error!, /didn’t accept/)
  assert.deepEqual(
    again.link!.step!.fields.map((f) => f.value),
    ['sam@example.com', undefined],
  )
  await answer('sam@example.com', ' right\n')
  const d = await until((x) => x.state === 'ready')
  assert.equal(d.link!.account, 'sam@example.com')
  assert.deepEqual(readValues('mail'), { user: 'sam@example.com', password: 'right' })
})

test('somebody else in Bridge’s place isn’t Bridge', async () => {
  await start()
  signed = false
  assert.equal(await findBridge(), 'closed')
})

test('it works with TLS from the start, too, and only with the certificate it has', async () => {
  await start(first, true)
  const at = (await findBridge()) as Place
  assert.deepEqual(
    [at.imap, at.smtp],
    [
      { host: '127.0.0.1', port: running!.ports[2], ssl: true },
      { host: '127.0.0.1', port: running!.ports[1], ssl: true },
    ],
  )
  const me = { user: 'sam@example.com', password: 'right' }
  const c = await imapClient(at, me)
  assert.equal(c.usable && c.secureConnection, true)
  c.close()
  await assert.rejects(imapClient({ ...at, certificate: second.cert }, me), /certificate/)
  await quit()
  const elsewhere = certificate('DNS:localhost')
  await start(elsewhere)
  await assert.rejects(imapClient((await findBridge()) as Place, me), /certificate/)
})

test('a Bridge that came back elsewhere, with another certificate, is found again; also to send', async () => {
  await start()
  await connected()
  const run = (name: string, args: unknown) =>
    mail
      .native!.tools()
      .find((t) => t.name === name)!
      .run(args, {} as never)
  assert.match(JSON.stringify(await run('search', {})), /Alle Post/, 'the folder flagged as all mail')
  for (const ssl of [false, true]) {
    await quit()
    await start(ssl ? first : second, ssl)
    const r = await run('send', { to: ['kim@example.com'], subject: 'Hi', body: 'Dinner?' })
    assert.match(JSON.stringify(r), /Sent\./)
    assert.match(sent, /Dinner\?/)
    sent = ''
    assert.equal((await connectors.check('mail')).state, 'ready')
  }
})

test('closed, offline and refused are told apart, and a refused login isn’t tried all the time', async () => {
  await start()
  await connected()
  offline = true
  const ports = running!.ports
  await quit()
  let d = await connectors.check('mail')
  assert.deepEqual([d.state, d.stateDetail, d.link!.fix], ['error', 'Proton Mail Bridge is closed.', { kind: 'open', label: 'Open Bridge' }])
  running = { ports, close: async () => [] }
  d = await connectors.check('mail')
  assert.match(d.stateDetail!, /offline/)
  assert.equal(d.link!.fix, null)
  offline = false
  password = 'changed'
  await start()
  logins = 0
  for (let i = 0; i < 3; i++) d = await connectors.check('mail')
  assert.deepEqual([d.state, d.link!.fix], ['needs_setup', { kind: 'connect', label: 'Fix it' }])
  assert.equal(logins, 1)
  try {
    // it may only have been unlocking: one more try, and that's it
    for (const minutes of [5, 10, 60]) {
      Date.now = () => real.now() + minutes * 60_000
      assert.equal((await mail.health()).state, 'needs_setup')
    }
    assert.equal(logins, 2)
  } finally {
    Date.now = real.now
  }
  // right again after all: nothing to type
  password = 'right'
  await connectors.connect('mail', 'http://localhost:7420')
  assert.equal((await until((x) => x.state === 'ready' && !x.link!.step)).link!.account, 'sam@example.com')
})

test('folders and labels are made where Bridge has them, and labelling leaves the email where it is', async () => {
  const server = await mailServer()
  const at = { imap: { host: 'localhost', port: server.ports.imap, ssl: true }, smtp: null, certificate: server.certificate }
  const me = { address: 'sam@example.com', user: server.user, password: server.password }
  const box = mailbox({ id: 'mail', name: () => 'Proton Mail', account: () => me, enter: (fn) => fn(at), refused: () => ready, roots: { folders: 'Folders/', labels: 'Labels/' } })
  const run = async (name: string, args: unknown) => {
    const r = await box
      .tools()
      .find((t) => t.name === name)!
      .run(args, {} as never)
    return (r.content[0] as { text: string }).text
  }
  try {
    assert.match(box.tools().find((t) => t.name === 'create_folder')!.description, /"Labels\/<name>"/)
    assert.equal(await run('create_folder', { path: 'Labels/Later' }), 'Made Labels/Later.')
    assert.equal(await run('create_folder', { path: 'Labels/Later' }), "There's a Labels/Later already.")
    server.folder('Folders/Trips')
    for (const subject of ['Flight', 'Hotel']) server.add(`Subject: ${subject}\r\nMessage-ID: <${subject}@x>\r\n\r\nHi\r\n`)
    assert.equal(await run('label', { ids: ['INBOX:1', 'INBOX:2'], label: 'later' }), 'Labelled 2 messages Labels/Later.')
    assert.deepEqual(
      [server.subjects('INBOX'), server.subjects('Labels/Later')],
      [
        ['Flight', 'Hotel'],
        ['Flight', 'Hotel'],
      ],
    )
    assert.match(await run('label', { ids: ['INBOX:1'], label: 'Folders/Trips' }), /isn't a label/)
    // by its id in the inbox, and by its own in the label
    assert.equal(await run('label', { ids: ['INBOX:1'], label: 'Labels/Later', remove: true }), 'Took Labels/Later off 1 message.')
    assert.equal(await run('label', { ids: ['Labels/Later:2'], label: 'Labels/Later', remove: true }), 'Took Labels/Later off 1 message.')
    assert.deepEqual([server.subjects('INBOX'), server.subjects('Labels/Later')], [['Flight', 'Hotel'], []])
  } finally {
    await box.stop()
    await server.close()
  }
})
