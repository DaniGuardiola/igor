// Any mailbox, against a mail server in memory (testkit.ts).
import { makeServices } from '@server/threads/testkit'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { ConnectorInfo } from '@shared/types'
import { downloadDir, readValues } from '@server/connectors/common'
import { createConnectors } from '@server/connectors/connectors'
import type { ConnectorEvent, ConnectorsService } from '@server/services'
import { findService, net4mail } from './find'
import { mailServer } from './testkit'
import mailManifest from '../mail/igor.json'
import manifest from './igor.json'
import { email } from '.'

const real = { ...net4mail, now: Date.now }
const ME = 'sam@example.com'
let k: ReturnType<typeof makeServices>
let connectors: ConnectorsService
let server: Awaited<ReturnType<typeof mailServer>>

before(() => {
  k = makeServices()
  connectors = createConnectors(k.s)
})
after(async () => {
  await connectors.stop()
  await k.dispose()
  Object.assign(net4mail, real, { certificate: undefined })
})

const start = async (capabilities?: string) => {
  server = await mailServer(capabilities)
  net4mail.certificate = server.certificate
  net4mail.mx = async () => []
  net4mail.text = async () => null
  net4mail.srv = async (name) => {
    const port = name.startsWith('_imaps.') ? server.ports.imap : name.startsWith('_submissions.') ? server.ports.smtp : 0
    return port ? [{ name: 'localhost', port, priority: 1, weight: 1 }] : []
  }
}
beforeEach(() => start())
afterEach(async () => {
  Date.now = real.now
  await connectors.disconnect('email')
  await server.close()
})

const until = async (ok: (d: ConnectorInfo) => boolean) => {
  for (let i = 0; i < 500; i++) {
    const d = (await connectors.get('email'))!
    if (ok(d)) return d
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`it never got there: ${JSON.stringify(await connectors.get('email'))}`)
}
const step = (title: string, error?: RegExp) =>
  until((d) => d.link!.step?.title === title && d.link!.step.kind === 'ask' && (!error || error.test((d.link!.step as any).error ?? ''))).then((d) => d.link!.step as any)
const answer = async (title: string, values: Record<string, string>) => connectors.answerConnect('email', (await step(title)).n, values)
const connect = async () => {
  await connectors.connect('email', 'http://localhost:7420')
  await answer('What’s your email address?', { address: ME })
  await answer('Sign in to localhost', { password: 'app-pass' })
  await until((d) => d.state === 'ready' && !d.link!.step)
}
/** on a server like this one instead */
const on = async (capabilities: string) => {
  await server.close()
  await start(capabilities)
}

const call = async (name: string, args: unknown = {}) => {
  const r = await email
    .native!.tools()
    .find((t) => t.name === name)!
    .run(args, { signal: new AbortController().signal, activity() {} } as any)
  const text = (r.content[0] as { text: string }).text
  return {
    text,
    error: !!r.isError,
    get v() {
      return JSON.parse(text)
    },
  }
}
const ids = async (args: unknown = {}): Promise<string[]> => (await call('search', args)).v.items.map((m: any) => m.id)
const mail = (subject: string, more: Record<string, string> = {}, body = 'Hi') =>
  `${Object.entries({ From: 'Wren <wren@example.org>', To: ME, Subject: subject, 'Message-ID': `<${subject.replace(/\W/g, '')}@x>`, ...more })
    .map(([name, value]) => `${name}: ${value}`)
    .join('\r\n')}\r\n\r\n${body}\r\n`
const of = (raw: string, name: string) => new RegExp(`^${name}: (.*)$`, 'im').exec(raw.replace(/\r\n[ \t]+/g, ' '))?.[1]

test('it can do with a mailbox what Proton Mail can', () => {
  assert.deepEqual(manifest.tools, mailManifest.tools)
  assert.deepEqual(manifest.watch, mailManifest.watch)
})

test('connecting: the address decides, a wrong password only asks for that again', async () => {
  server.add(mail('Old', { From: 'Sam Juniper <sam@example.com>', To: 'wren@example.org' }), { folder: 'Sent' })
  await connectors.connect('email', 'http://localhost:7420')
  await answer('What’s your email address?', { address: 'sam' })
  await step('What’s your email address?', /whole address/)
  await answer('What’s your email address?', { address: 'sam@outlook.com' })
  await step('What’s your email address?', /Microsoft/)
  await answer('What’s your email address?', { address: ME })
  const first = await step('Sign in to localhost')
  assert.deepEqual(
    first.fields.map((f: any) => f.key),
    ['password'],
  )
  await answer('Sign in to localhost', { password: 'nope' })
  // maybe the login isn't the address
  const again = await step('Sign in to localhost', /didn’t accept/)
  assert.deepEqual(
    again.fields.map((f: any) => [f.key, f.value]),
    [
      ['user', ME],
      ['password', undefined],
    ],
  )
  await answer('Sign in to localhost', { user: ME, password: 'app-pass' })
  const d = await until((d) => d.state === 'ready' && !d.link!.step)
  assert.equal(d.link!.account, ME)
  const { name, imap, smtp } = readValues('email')!
  assert.deepEqual({ name, imap, smtp }, { name: 'Sam Juniper', imap: `tls://localhost:${server.ports.imap}`, smtp: `tls://localhost:${server.ports.smtp}` })
})

test('connecting: where nobody knows, the owner says where', async () => {
  const srv = net4mail.srv
  net4mail.srv = async () => []
  await connectors.connect('email', 'http://localhost:7420')
  await answer('What’s your email address?', { address: 'sam@example.invalid' })
  await answer('Where’s your mail?', { imap: 'outlook.office365.com', smtp: 'smtp.office365.com' })
  await step('Where’s your mail?', /Microsoft/)
  await answer('Where’s your mail?', { imap: 'localhost:1', smtp: `localhost:${server.ports.smtp}` })
  await step('Where’s your mail?', /No mail server answers at localhost:1\./)
  await answer('Where’s your mail?', { choice: 'address' })
  net4mail.srv = srv
  await answer('What’s your email address?', { address: ME })
  await step('Sign in to localhost')
})

test('an app password is taken as it’s shown, with its spaces', async () => {
  const gmail = await findService('sam@gmail.com')
  assert.ok(gmail && typeof gmail === 'object' && gmail.page)
  net4mail.mx = async () => []
  await connectors.connect('email', 'http://localhost:7420')
  await answer('What’s your email address?', { address: 'sam@gmail.com' })
  const s = await step('Sign in to Gmail')
  assert.deepEqual(s.action, { label: 'Get one', url: 'https://myaccount.google.com/apppasswords' })
  assert.deepEqual(
    s.fields.map((f: any) => f.label),
    ['App password'],
  )
  await connectors.cancelConnect('email')
})

test('search looks everywhere but in spam and trash; a conversation has both sides', async () => {
  await connect()
  server.add(mail('Dinner'), { at: new Date('2026-12-01T10:00:00Z') })
  server.add(mail('Re: Dinner', { From: ME, To: 'wren@example.org', 'In-Reply-To': '<Dinner@x>', References: '<Dinner@x>' }), { folder: 'Sent', at: new Date('2026-12-02T10:00:00Z') })
  server.add(mail('Win a car'), { folder: 'Junk' })
  server.add(mail('Invoice'), { at: new Date('2026-12-03T10:00:00Z'), flags: ['\\Seen'] })
  assert.deepEqual(await ids(), ['INBOX:2', 'Sent:1', 'INBOX:1'])
  assert.deepEqual(await ids({ folder: 'spam' }), ['Junk:1'])
  assert.deepEqual(await ids({ thread: 'INBOX:1' }), ['Sent:1', 'INBOX:1'])
  assert.deepEqual(await ids({ unread: true, since: '2026-12-01', before: '2026-12-02' }), ['INBOX:1'])
  assert.deepEqual(await ids({ limit: 1, cursor: '1' }), ['Sent:1'])
  // while the folder is open
  server.add(mail('Just now'))
  assert.deepEqual(await ids({ subject: 'just' }), ['INBOX:3'])
  assert.ok(!server.asked.some((x) => /BODY\[/.test(x)), 'reading marks nothing read')
})

test('a big mailbox is never asked for all of its mail', async () => {
  await connect()
  for (let i = 0; i < 3000; i++) server.add(mail(`News ${i}`), { at: new Date(Date.UTC(2020, 1, 1, 0, i)) })
  server.asked.length = 0
  const { v } = await call('search', { folder: 'inbox' })
  assert.deepEqual([v.total, v.items.length, v.items[0].id, v.nextCursor], [3000, 20, 'INBOX:3000', '20'])
  assert.match(v.note, /newest 500/)
  assert.ok(server.asked.some((x) => x.startsWith('FETCH 2501:* ')))
  assert.ok(!server.asked.some((x) => x.startsWith('UID SEARCH')))
})

test('odd encodings and attachments', async () => {
  await connect()
  const raw = [
    'From: =?ISO-2022-JP?B?GyRCOzNFRBsoQg==?= <y@example.org>',
    `To: ${ME}`,
    'Subject: =?koi8-r?B?8NLJ18XU?=',
    'Content-Type: multipart/mixed; boundary=b',
    '',
    '--b',
    'Content-Type: text/html; charset=windows-1252',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    '<style>p{color:red}</style><p>Total: =80 12</p>',
    '--b',
    'Content-Type: application/pdf',
    "Content-Disposition: attachment; filename*0*=UTF-8''%D1%81%D1%87; filename*1*=%D1%91%D1%82.pdf",
    'Content-Transfer-Encoding: base64',
    '',
    'JVBERi0=',
    '--b',
    'Content-Type: application/zip',
    'Content-Transfer-Encoding: base64',
    '',
    'UEsDBA==',
    '--b--',
    '',
  ].join('\r\n')
  server.add(raw, { at: new Date('2026-12-01T10:00:00Z') })
  const { v } = await call('read', { id: 'INBOX:1' })
  assert.deepEqual([v.from, v.subject, v.body, v.date], ['山田 <y@example.org>', 'Привет', 'Total: € 12', '2026-12-01T10:00:00.000Z'])
  assert.deepEqual(
    v.attachments.map((a: any) => a.filename),
    ['счёт.pdf', 'attachment-1'],
  )
  const file = (await call('get_attachment', { id: 'INBOX:1' })).v.path
  assert.equal(path.basename(file), 'счёт.pdf')
  assert.equal(fs.readFileSync(file, 'utf8'), '%PDF-')
  assert.match((await call('get_attachment', { id: 'INBOX:1', index: 5 })).text, /0: счёт\.pdf, 1: attachment-1/)

  const mine = path.join(downloadDir('email'), 'milk, eggs.txt')
  fs.writeFileSync(mine, 'milk')
  assert.match((await call('forward', { id: 'INBOX:1', to: ['otto@example.org'], attachments: [mine] })).text, /^Sent\./)
  const { raw: sent } = server.sent[0]
  assert.equal(of(sent, 'Subject'), '=?UTF-8?B?RndkOiDQn9GA0LjQstC10YI=?=')
  for (const part of ['JVBERi0=', 'UEsDBA==', 'filename="milk, eggs.txt"']) assert.ok(sent.includes(part), part)
})

test('an answer goes to the right people, belongs to the conversation, and is in Sent', async () => {
  await connect()
  server.add(mail('Dinner', { 'Reply-To': 'wren@work.example.org', To: `${ME}, Otto <otto@example.org>`, Cc: 'WREN@work.example.org, juniper@example.org', References: '<a@x> <b@x>' }))
  await call('reply', { id: 'INBOX:1', body: 'Yes', replyAll: true })
  const [first] = server.sent
  assert.deepEqual(first.to, ['wren@work.example.org', 'otto@example.org', 'juniper@example.org'])
  assert.deepEqual([of(first.raw, 'To'), of(first.raw, 'Subject'), of(first.raw, 'In-Reply-To')], ['wren@work.example.org', 'Re: Dinner', '<Dinner@x>'])
  assert.equal(of(first.raw, 'References'), '<a@x> <b@x> <Dinner@x>')
  assert.deepEqual(server.subjects('Sent'), ['Re: Dinner'])
  assert.deepEqual([...server.folders.get('Sent')!.mails[0].flags], ['\\Seen'])
  assert.deepEqual([...server.folders.get('INBOX')!.mails[0].flags], ['\\Answered'])
  // more to say to them
  await call('reply', { id: 'Sent:1', body: 'At eight' })
  assert.deepEqual(server.sent[1].to, ['wren@work.example.org'])
  assert.deepEqual((await ids({ thread: 'INBOX:1' })).sort(), ['INBOX:1', 'Sent:1', 'Sent:2'])

  await call('send', { to: ['"Juniper, Otto" <otto@example.org>'], cc: 'wren@example.org, fern@example.org', subject: 'Dinner', body: 'At eight' })
  assert.deepEqual(server.sent.pop()!.to, ['otto@example.org', 'wren@example.org', 'fern@example.org'])

  await call('draft', { replyToId: 'INBOX:1', body: 'Maybe' })
  const draft = server.folders.get('Drafts')!.mails[0]
  assert.equal(of(draft.raw.toString(), 'In-Reply-To'), '<Dinner@x>')
  assert.deepEqual([...draft.flags], ['\\Draft', '\\Seen'])
  assert.equal(server.sent.length, 2)
})

test('what the owner is asked says whom an answer goes to', async () => {
  await connect()
  const asks = (name: string, args: unknown) => email.native!.tools().find((t) => t.name === name)!.describe!(args)
  server.add(mail('Dinner', { 'Reply-To': 'wren@work.example.org' }))
  assert.equal(asks('reply', { id: 'INBOX:1', body: 'Yes' }), 'Reply to an email: Yes')
  await ids()
  assert.equal(asks('reply', { id: 'INBOX:1', body: 'Yes' }), 'Reply to wren@work.example.org: Yes')
  server.add(mail('Lunch', { Cc: 'otto@example.org' }))
  await call('read', { id: 'INBOX:2' })
  assert.equal(asks('reply', { id: 'INBOX:2', body: 'Yes', replyAll: true }), 'Reply to wren@example.org, otto@example.org: Yes')
  assert.equal(asks('forward', { id: 'INBOX:1', to: ['otto@example.org'] }), 'Forward “Dinner” to otto@example.org')
})

test('it says who didn’t get it, and keeps one copy', async () => {
  await connect()
  server.unknown = ['nobody@example.org']
  assert.match((await call('send', { to: ['nobody@example.org'], subject: 'A', body: 'a' })).text, /^Not sent/)
  assert.deepEqual(server.subjects('Sent'), [])
  server.keepsSent = true
  const r = await call('send', { to: ['nobody@example.org', 'wren@example.org'], bcc: ['otto@example.org'], subject: 'B', body: 'b' })
  assert.match(r.text, /^Sent, but these addresses were rejected: nobody@example\.org/)
  assert.deepEqual(server.sent[0].to, ['wren@example.org', 'otto@example.org'])
  assert.doesNotMatch(server.sent[0].raw, /otto/)
  assert.deepEqual(server.subjects('Sent'), ['B'])
})

test('moving: also on a server that can only copy, and never away without a copy', async () => {
  await on('UIDPLUS SPECIAL-USE LIST-STATUS')
  await connect()
  server.folder('Trips')
  server.add(mail('Flight'))
  assert.match((await call('move', { ids: ['INBOX:1'], folder: 'trips' })).text, /^Moved 1 message to Trips/)
  assert.deepEqual([server.subjects('INBOX'), server.subjects('Trips')], [[], ['Flight']])
  assert.match((await call('trash', { ids: ['Trips:1'] })).text, /^Moved 1 message to Trash/)
  assert.ok((await call('move', { ids: ['Trash:1'], folder: 'nope' })).error)
  assert.deepEqual(server.subjects('Trash'), ['Flight'])
  // it was INBOX:1 until it was moved
  assert.match((await call('trash', { ids: ['INBOX:1'] })).text, /^Moved 0 messages to Trash\. 1 is not there any more/)
  assert.match((await call('mark', { ids: ['Trash:1', 'Trash:9'], read: true })).text, /^Updated 1 message\. 1 is not/)
})

test('Gmail: from All Mail a folder is a label, and the inbox is one, too', async () => {
  await on('X-GM-EXT-1 UIDPLUS MOVE SPECIAL-USE LIST-STATUS')
  server.folder('All', '\\All')
  server.folder('Trips')
  await connect()
  server.add(mail('Flight'), { folder: 'All' })
  server.add(mail('Flight'))
  server.asked.length = 0
  await call('move', { ids: ['All:1'], folder: 'Trips' })
  const stores = server.asked.filter((x) => x.startsWith('UID STORE'))
  assert.equal(stores.length, 2)
  assert.match(stores[0], /^UID STORE 1 \+X-GM-LABELS\S* \(?"?Trips/)
  assert.match(stores[1], /^UID STORE 1 -X-GM-LABELS\S* \(?"?\\\\?Inbox/)
  // it's there already
  assert.match((await call('move', { ids: ['INBOX:1'], folder: 'inbox' })).text, /^Moved 0/)
  assert.deepEqual(server.subjects('INBOX'), ['Flight'])
  // what they write from another address of theirs isn't news
  const news: ConnectorEvent[] = []
  const look = () => email.events!.poll((e) => news.push(e), new AbortController().signal)
  await look()
  server.add(mail('Mine', { From: 'sam@work.example.com' }), { folder: 'All', labels: ['\\Sent'] })
  server.add(mail('Hotel'), { folder: 'All', labels: ['\\Inbox'] })
  await look()
  assert.deepEqual(
    news.map((e) => e.data.subject),
    ['Hotel'],
  )
  // it keeps what's sent itself
  await call('send', { to: ['wren@example.org'], subject: 'A', body: 'a' })
  assert.deepEqual(server.subjects('Sent'), [])
})

test('a lost connection is made again, and one that only looks alive is noticed', async () => {
  await connect()
  server.add(mail('Dinner'))
  assert.deepEqual(await ids(), ['INBOX:1'])
  server.cut()
  assert.deepEqual(await ids(), ['INBOX:1'])
  server.mode = 'down'
  server.cut()
  assert.equal((await call('search')).text, 'Can’t reach localhost right now.')
  server.mode = 'up'
  assert.deepEqual(await ids(), ['INBOX:1'])
  // the Mac slept, and the other side forgot about it
  server.mode = 'silent'
  Date.now = () => real.now() + 30_000
  const going = ids()
  setTimeout(() => (server.mode = 'up'), 1000)
  assert.deepEqual(await going, ['INBOX:1'])
})

test('a password that stopped working isn’t tried over and over', async () => {
  await connect()
  server.password = 'another'
  server.cut()
  const logins = () => server.asked.filter((x) => x.startsWith('LOGIN')).length
  const before = logins()
  for (let i = 0; i < 4; i++) assert.match((await call('search')).text, /doesn’t accept igor’s password/)
  assert.equal(logins(), before + 1)
  assert.equal((await connectors.check('email'))!.state, 'needs_setup')
  // and only the password is asked again
  await connectors.connect('email', 'http://localhost:7420')
  await answer('Sign in to localhost', { password: 'another' })
  await until((d) => d.state === 'ready' && !d.link!.step)
})

test('new mail: once, wherever it lands, and what came while the connection was gone', async () => {
  await connect()
  server.folder('Trips')
  server.add(mail('Before'))
  const news: ConnectorEvent[] = []
  const look = () => email.events!.poll((e) => news.push(e), new AbortController().signal)
  const told = () => news.splice(0).map((e) => [e.data.id, e.data.subject])
  await look()
  assert.deepEqual(told(), [])

  server.add(mail('Friday', { 'In-Reply-To': '<a@x>' }))
  server.add(mail('Flight'), { folder: 'Trips' })
  server.add(mail('Win a car'), { folder: 'Junk' })
  server.add(mail('Mine', { From: ME }))
  await look()
  assert.deepEqual(news.find((e) => e.data.subject === 'Friday')!.data.references, ['<a@x>'])
  assert.deepEqual(told().sort(), [
    ['INBOX:2', 'Friday'],
    ['Trips:1', 'Flight'],
  ])

  // filed, and something old from elsewhere
  await call('move', { ids: ['INBOX:2'], folder: 'Trips' })
  server.add(mail('Long ago'), { folder: 'Trips', at: new Date('2020-01-01') })
  await look()
  assert.deepEqual(told(), [])

  server.mode = 'down'
  server.cut()
  await assert.rejects(look(), /Can’t reach/)
  server.add(mail('While away'))
  server.mode = 'up'
  await look()
  await look()
  assert.deepEqual(told(), [['INBOX:4', 'While away']])

  // numbered anew: not everything is news
  const inbox = server.folders.get('INBOX')!
  inbox.validity += 100
  inbox.mails = inbox.mails.slice(0, 1)
  inbox.mails[0].at = new Date('2026-01-01')
  server.cut()
  await look()
  assert.deepEqual(told(), [])
})

test('labels: Gmail’s own, and elsewhere a copy that only Gmail and Proton Mail take off', async () => {
  await connect()
  assert.match((await call('create_folder', { path: 'Trips' })).text, /^Made Trips\./)
  server.add(mail('Flight'))
  assert.match((await call('label', { ids: ['INBOX:1'], label: 'trips' })).text, /^Copied 1 message to Trips\./)
  assert.deepEqual([server.subjects('INBOX'), server.subjects('Trips')], [['Flight'], ['Flight']])
  assert.match((await call('label', { ids: ['Trips:1'], label: 'Trips', remove: true })).text, /has no labels/)
  assert.deepEqual(server.subjects('Trips'), ['Flight'])
  await connectors.disconnect('email')
  await on('X-GM-EXT-1 UIDPLUS MOVE SPECIAL-USE LIST-STATUS')
  server.folder('Trips')
  await connect()
  const m = server.add(mail('Flight'))
  assert.match((await call('label', { ids: ['INBOX:1'], label: 'inbox' })).text, /INBOX isn't a label/)
  assert.match((await call('label', { ids: ['INBOX:1'], label: 'Trips' })).text, /^Labelled 1 message Trips\./)
  assert.deepEqual([[...m.labels], server.subjects('Trips')], [['Trips'], []])
  assert.match((await call('label', { ids: ['INBOX:1'], label: 'Trips', remove: true })).text, /^Took Trips off 1 message\./)
  assert.equal(m.labels.size, 0)
})
