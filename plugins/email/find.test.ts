import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { findService, net4mail, openDoor } from './find'
import { mailServer } from './testkit'

const real = { ...net4mail }
let asked: string[] = []

beforeEach(() => {
  asked = []
  Object.assign(net4mail, { mx: async () => [], srv: async () => [], text: async (url: string) => (asked.push(url), null) })
})
afterEach(() => void Object.assign(net4mail, real, { certificate: undefined }))

test('the well-known ones are known by their domain, without asking anybody', async () => {
  net4mail.mx = async () => assert.fail('asked')
  const gmail = await findService('Sam@Gmail.com')
  assert.deepEqual(gmail, {
    name: 'Gmail',
    imap: { host: 'imap.gmail.com', port: 993, ssl: true },
    smtp: { host: 'smtp.gmail.com', port: 465, ssl: true },
    page: 'https://myaccount.google.com/apppasswords',
    help: 'One made just for igor. It needs 2-Step Verification.',
    login: undefined,
  })
  const name = async (address: string) => {
    const s = await findService(address)
    return s && typeof s === 'object' ? s.name : s
  }
  assert.equal(await name('sam@me.com'), 'iCloud Mail')
  assert.equal(await name('sam@yahoo.co.uk'), 'Yahoo Mail')
  assert.equal(await name('sam@fastmail.com'), 'Fastmail')
  assert.match((await name('sam@hotmail.co.uk'))!, /Microsoft/)
  assert.match((await name('sam@proton.me'))!, /Connect Proton Mail/)
  assert.match((await name('sam@tuta.com'))!, /Tuta/)
})

test('a domain of one’s own is where its mail goes', async () => {
  const goesTo = async (host: string) => {
    net4mail.mx = async () => [host]
    return findService('sam@example.com')
  }
  assert.equal(((await goesTo('aspmx.l.google.com')) as any).name, 'Gmail')
  assert.equal(((await goesTo('in1-smtp.messagingengine.com')) as any).name, 'Fastmail')
  // Apple wants the Apple Account's address, not this one
  assert.equal(((await goesTo('mx01.mail.icloud.com')) as any).login, 'iCloud address')
  assert.match(String(await goesTo('example-com.mail.protection.outlook.com')), /Microsoft/)
  assert.match(String(await goesTo('mail.protonmail.ch')), /Proton/)
  assert.equal(((await goesTo('mx-biz.mail.am0.yahoodns.net')) as any).name, 'Yahoo Mail')
  assert.equal(((await goesTo('mx-aol.mail.gm0.yahoodns.net')) as any).name, 'AOL')
  assert.deepEqual(asked, [])
})

const listing = (imap: string, socket = 'SSL') => `<clientConfig><emailProvider id="x"><displayShortName>Post</displayShortName>
  <incomingServer type="pop3"><hostname>pop.host.test</hostname><port>995</port><socketType>SSL</socketType><username>x</username><authentication>password-cleartext</authentication></incomingServer>
  <incomingServer type="imap"><hostname>${imap}</hostname><port>993</port><socketType>${socket}</socketType><username>%EMAILLOCALPART%</username><authentication>password-cleartext</authentication></incomingServer>
  <outgoingServer type="smtp"><hostname>smtp.%EMAILDOMAIN%</hostname><port>587</port><socketType>STARTTLS</socketType><username>x</username><authentication>password-cleartext</authentication></outgoingServer>
</emailProvider></clientConfig>`

test('the domain’s own word, then Thunderbird’s list, also for who runs its mail', async () => {
  net4mail.text = async (url) => (asked.push(url), url.startsWith('https://autoconfig.example.test/') ? listing('imap.example.test') : null)
  assert.deepEqual(await findService('sam@example.test'), {
    name: 'Post',
    imap: { host: 'imap.example.test', port: 993, ssl: true },
    smtp: { host: 'smtp.example.test', port: 587, ssl: false },
    user: 'sam',
  })
  // whose address it is goes to nobody but the domain itself
  for (const url of asked) if (!url.startsWith('https://autoconfig.example.test/')) assert.doesNotMatch(url, /sam/)

  net4mail.mx = async () => ['mx1.host.test']
  net4mail.text = async (url) => (url === 'https://autoconfig.thunderbird.net/v1.1/host.test' ? listing('imap.host.test') : null)
  assert.equal(((await findService('sam@example.test')) as any).imap.host, 'imap.host.test')
  net4mail.text = async (url) => (url === 'https://autoconfig.thunderbird.net/v1.1/host.test' ? listing('outlook.office365.com') : null)
  assert.match(String(await findService('sam@example.test')), /Microsoft/)
  // a well-known one after all
  net4mail.text = async (url) => (url === 'https://autoconfig.thunderbird.net/v1.1/host.test' ? listing('imap.mail.yahoo.com') : null)
  assert.match(((await findService('sam@example.test')) as any).page, /yahoo/)
})

test('a server that wouldn’t hide the password is none', async () => {
  net4mail.text = async () => listing('imap.example.test', 'plain')
  assert.equal(await findService('sam@example.invalid'), null)
})

test('what the domain’s DNS says', async () => {
  const says: Record<string, { name: string; port: number }> = {
    '_imaps._tcp.example.test': { name: 'in.example.test', port: 993 },
    '_submission._tcp.example.test': { name: 'out.example.test', port: 587 },
    '_submissions._tcp.example.test': { name: '.', port: 0 },
  }
  net4mail.srv = async (name) => (says[name] ? [{ ...says[name], priority: 1, weight: 1 }] : [])
  assert.deepEqual(await findService('sam@example.test'), {
    name: 'in.example.test',
    imap: { host: 'in.example.test', port: 993, ssl: true },
    smtp: { host: 'out.example.test', port: 587, ssl: false },
  })
  says['_submission._tcp.example.test'].port = 465
  assert.equal(((await findService('sam@example.test')) as any).smtp.ssl, true)
})

test('a server is one when a mail server answers there, with a certificate that’s right', async () => {
  const server = await mailServer()
  const at = `localhost:${server.ports.imap}`
  try {
    assert.equal(await openDoor([at], 'imap'), null)
    net4mail.certificate = server.certificate
    assert.deepEqual(await openDoor(['localhost:1', at], 'imap'), { host: 'localhost', port: server.ports.imap, ssl: true })
    assert.equal(await openDoor([at], 'smtp'), null)
    assert.equal(await openDoor(['not a host:x'], 'imap'), null)
  } finally {
    await server.close()
  }
})
