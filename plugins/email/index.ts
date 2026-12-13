// Any mailbox over IMAP and SMTP: Gmail, iCloud, Fastmail, Yahoo and the rest, with the address and (for most) an app
// password. find.ts knows where an address has its servers; what can be done with the mailbox is in plugins/mail/box.ts.
import { broken, builtin, errMsg, portOpen, readValues, ready, signedOut, type Health } from '@server/connectors/common'
import type { ConnectFlow } from '@server/flow'
import { logger } from '@server/log'
import { hangUp, imapClient, isRefusal, mailbox, smtpClient, Trouble, type Account, type Door, type Login, type Place } from '../mail/box'
import { closedHost, findService, knownHost, net4mail, openDoor, type Service } from './find'
import icon from './icon.svg' with { type: 'text' }
import manifest from './igor.json'

const log = logger('email')
const ID = 'email'

const written = (d: Door) => `${d.ssl ? 'tls' : 'starttls'}://${d.host}:${d.port}`
function door(text: string | undefined): Door | null {
  const [, how, host, port] = /^(tls|starttls):\/\/(.+):(\d+)$/.exec(text ?? '') ?? []
  return host ? { host, port: Number(port), ssl: how === 'tls' } : null
}

/** what was saved when it was connected */
function saved(): { account: Account; service: Service } | null {
  const v = readValues(ID)
  const [imap, smtp] = [door(v?.imap), door(v?.smtp)]
  if (!v?.address || !v.password || !imap || !smtp) return null
  return {
    account: { address: v.address, user: v.user, password: v.password, name: v.name || undefined },
    service: { name: v.service, page: v.page || undefined, imap, smtp, certificate: net4mail.certificate },
  }
}

const name = () => saved()?.service.name ?? 'Email'
const unreachable = (what: string) => broken(`Can’t reach ${what} right now.`)

async function enter<T>(fn: (at: Place) => Promise<T>): Promise<T> {
  const { service } = saved()!
  try {
    return await fn(service)
  } catch (e) {
    if (isRefusal(e)) throw e
    log.debug(`no way in: ${errMsg(e)}`)
    throw new Trouble(unreachable(service.name))
  }
}

const box = mailbox({
  id: ID,
  name,
  account: () => saved()?.account ?? null,
  enter,
  refused: () => signedOut(`${name()} doesn’t accept igor’s password any more.`),
  // some say so while they have trouble of their own
  forgiveAfter: 60 * 60_000,
  keepSent: true,
})

async function health(): Promise<Health> {
  const now = saved()
  if (!now) return signedOut('Signed out.')
  if (box.refused()) return box.check()
  const { host, port } = now.service.imap
  return (await portOpen(host, port, 2_500)) ? ready : unreachable(now.service.name)
}

// ── connecting it ──────────────────────────────────────────────────────────────────────────────

/** Signs in to both; null: it works, with the name they write under. Otherwise what's wrong. */
async function tryIt(at: Service, a: Login, address: string): Promise<{ name: string } | { wrong: string; refused?: true }> {
  const place = { ...at, certificate: net4mail.certificate }
  let where = at.imap.host
  const c = await imapClient(place, a).catch((e) => e as Error)
  if (!(c instanceof Error)) {
    const as = await writesAs(c, address).catch(() => '')
    await hangUp(c)
    where = at.smtp!.host
    const t = await smtpClient(place, a).catch((e) => e as Error)
    if (!(t instanceof Error)) {
      t.close()
      return { name: as }
    }
    return problem(t)
  }
  return problem(c)

  function problem(e: Error) {
    if (!isRefusal(e)) {
      log.warn(`connecting: ${where}: ${errMsg(e)}`)
      return { wrong: /certificate|self.signed/i.test(errMsg(e)) ? `${where} has a certificate igor can’t trust.` : `Can’t reach ${where} right now.` }
    }
    return {
      wrong: at.page ? `${at.name} didn’t accept that. It has to be an app password, not your usual one.` : `${where} didn’t accept that. Some services want an app password.`,
      refused: true as const,
    }
  }
}

/** the name beside their address, as the last emails they sent have it */
async function writesAs(c: Awaited<ReturnType<typeof imapClient>>, address: string): Promise<string> {
  const sent = (await c.list()).find((m) => m.specialUse === '\\Sent')
  const box = sent && (await c.mailboxOpen(sent.path, { readOnly: true }))
  if (!box?.exists) return ''
  const mails = await c.fetchAll(`${Math.max(1, box.exists - 19)}:*`, { envelope: true })
  return mails.flatMap((m) => m.envelope?.from ?? []).findLast((f) => f.name && f.address?.toLowerCase() === address.toLowerCase())?.name ?? ''
}

const OTHER = { id: 'address', label: 'Another address' }

async function askAddress(flow: ConnectFlow, before: string): Promise<{ address: string; service: Service }> {
  let address = before
  let error: string | undefined
  for (;;) {
    address = (await flow.ask({ title: 'What’s your email address?', error, fields: [{ key: 'address', label: 'Email address', kind: 'text', value: address, placeholder: 'you@example.com' }] }))
      .address
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>.]+$/.test(address)) {
      error = 'That isn’t a whole address.'
      continue
    }
    const found = await findService(address)
    if (typeof found === 'string') {
      error = found
      continue
    }
    const service = found ?? (await askServers(flow, address))
    if (service) return { address, service }
    error = undefined
  }
}

/** null: they'd rather use another address */
async function askServers(flow: ConnectFlow, address: string, now?: Service): Promise<Service | null> {
  const domain = address.split('@')[1]
  let imap = now?.imap.host ?? `imap.${domain}`
  let smtp = now?.smtp?.host ?? `smtp.${domain}`
  let error: string | undefined
  for (;;) {
    const v = await flow.ask({
      title: 'Where’s your mail?',
      error,
      fields: [
        { key: 'imap', label: 'Incoming mail (IMAP)', kind: 'text', value: imap },
        { key: 'smtp', label: 'Outgoing mail (SMTP)', kind: 'text', value: smtp },
      ],
      choices: [OTHER],
    })
    if (v.choice) return null
    ;[imap, smtp] = [v.imap.toLowerCase(), v.smtp.toLowerCase()]
    const known = knownHost(imap)
    if (known) return known
    const closed = closedHost(imap)
    const [i, s] = closed ? [] : await Promise.all([openDoor([imap], 'imap'), openDoor([smtp], 'smtp')])
    if (i && s) return { name: i.host, imap: i, smtp: s }
    error = closed ?? `No mail server answers at ${i ? smtp : imap}.`
  }
}

async function connect(flow: ConnectFlow) {
  const before = saved()
  let { address = '', user = '' } = before?.account ?? {}
  // only its password stopped working
  let service = before && box.refused() ? before.service : null
  let error: string | undefined
  /** maybe the login isn't the address */
  let doubt = false
  for (;;) {
    if (!service) {
      ;({ address, service } = await askAddress(flow, address))
      user = service.login ? '' : (service.user ?? address)
      doubt = false
      error = undefined
    }
    const { page, login } = service
    const asksLogin = doubt || !!login
    const v = await flow.ask({
      title: `Sign in to ${service.name}`,
      action: page ? { label: 'Get one', url: page } : undefined,
      error,
      fields: [
        ...(asksLogin ? [{ key: 'user', label: login ?? 'Username', kind: 'text' as const, value: user }] : []),
        { key: 'password', label: page ? 'App password' : 'Password', kind: 'secret', help: page && (service.help ?? 'One made just for igor, not your usual password.') },
      ],
      choices: [OTHER, ...(page ? [] : [{ id: 'servers', label: 'Other servers' }])],
    })
    if (v.choice === 'servers') {
      service = (await askServers(flow, address, service)) ?? null
      error = undefined
      continue
    }
    if (v.choice) {
      service = null
      continue
    }
    if (asksLogin) user = v.user
    // they're shown in groups of four
    const password = page ? v.password.replace(/\s/g, '') : v.password
    const is = await tryIt(service, { user, password }, address)
    if ('wrong' in is) {
      error = is.wrong
      doubt ||= !!is.refused && !page
      continue
    }
    // another mailbox: new mail counts from now
    if (address !== before?.account.address) box.fromNow()
    return {
      account: address,
      extra: service.name,
      values: { address, user, password, name: is.name, service: service.name, page: page ?? '', imap: written(service.imap), smtp: written(service.smtp!) },
    }
  }
}

export const email = builtin(manifest, icon, {
  health,
  deepCheck: () => box.check(),
  connect,
  async disconnect() {
    box.fromNow()
  },
  native: { tools: box.tools, stop: box.stop },
  events: box.events,
  reset: box.reset,
})
