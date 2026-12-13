// Which mail service an address belongs to and where its servers are: the well-known ones by their domain, or by where a
// domain of one's own gets its mail. For the rest, what the domain says itself, what Thunderbird's list of providers says,
// and the names everybody uses.
import { promises as dns } from 'node:dns'
import net from 'node:net'
import tls from 'node:tls'
import { heard, type Door, type Place } from '../mail/box'

export interface Service extends Place {
  /** "Gmail"; the name of its server when igor doesn't know better */
  name: string
  /** its page for app passwords; none: it takes the usual password */
  page?: string
  /** what's good to know about that, beside the field */
  help?: string
  /** what the login is called, when it isn't the address */
  login?: string
  /** what it signs in with, when that isn't the whole address */
  user?: string
}

/** The network, as an object so that tests can be one. */
export const net4mail = {
  mx: async (domain: string) => (await dns.resolveMx(domain)).sort((a, b) => a.priority - b.priority).map((r) => r.exchange.toLowerCase()),
  srv: (name: string) => dns.resolveSrv(name),
  async text(url: string): Promise<string | null> {
    const res = await fetch(url, { signal: AbortSignal.timeout(6_000), redirect: 'error' })
    return res.ok ? (await res.text()).slice(0, 100_000) : null
  },
  /** only tests have one */
  certificate: undefined as string | undefined,
}

const at = (host: string, port: number): Door => ({ host, port, ssl: port === 993 || port === 465 })
const service = (name: string, imap: string, smtp: string, port: number, more: Partial<Service>): Service => ({ name, imap: at(imap, 993), smtp: at(smtp, port), ...more })

const KNOWN: { domain: RegExp; mx?: RegExp; is: Service }[] = [
  {
    domain: /^(gmail|googlemail)\.com$/,
    mx: /\.(google|googlemail)\.com$/,
    is: service('Gmail', 'imap.gmail.com', 'smtp.gmail.com', 465, { page: 'https://myaccount.google.com/apppasswords', help: 'One made just for igor. It needs 2-Step Verification.' }),
  },
  {
    domain: /^(icloud|me|mac)\.com$/,
    mx: /\.icloud\.com$/,
    is: service('iCloud Mail', 'imap.mail.me.com', 'smtp.mail.me.com', 587, { page: 'https://account.apple.com/account/manage/section/security', login: 'iCloud address' }),
  },
  {
    domain: /^((aol|aim)\.(com|co\.uk|de|fr)|verizon\.net)$/,
    mx: /^mx-aol\./,
    is: service('AOL', 'imap.aol.com', 'smtp.aol.com', 465, { page: 'https://login.aol.com/myaccount/security/app-password' }),
  },
  {
    // Yahoo Japan is another company
    domain: /^(yahoo\.(?!co\.jp$)[a-z.]+|ymail\.com|rocketmail\.com|myyahoo\.com)$/,
    // the rest of yahoodns.net are providers with servers of their own
    mx: /^mx-biz\..*\.yahoodns\.net$/,
    is: service('Yahoo Mail', 'imap.mail.yahoo.com', 'smtp.mail.yahoo.com', 465, { page: 'https://login.yahoo.com/myaccount/security/app-password' }),
  },
  {
    domain: /^fastmail\.[a-z.]+$/,
    mx: /\.messagingengine\.com$/,
    is: service('Fastmail', 'imap.fastmail.com', 'smtp.fastmail.com', 465, { page: 'https://app.fastmail.com/settings/security' }),
  },
]

/** the ones that don't let igor in */
const CLOSED: { domain: RegExp; mx: RegExp; why: string }[] = [
  {
    domain: /^(outlook|hotmail|live|msn|windowslive)\.[a-z.]+$/,
    mx: /\.(outlook\.com|mx\.microsoft)$/,
    why: 'Microsoft doesn’t let other apps in with a password, so Outlook can’t be connected.',
  },
  { domain: /^(proton\.me|protonmail\.(com|ch)|pm\.me)$/, mx: /\.protonmail\.ch$/, why: 'That’s at Proton. Connect Proton Mail instead.' },
  { domain: /^(tuta|tutanota|tutamail)\.[a-z]+$|^(keemail\.me)$/, mx: /\.tutanota\.de$/, why: 'Tuta doesn’t let other apps in.' },
]
/** also when the owner types the servers */
export const closedHost = (host: string) => (/(^|\.)(outlook|office365)\.com$/.test(host) ? CLOSED[0].why : null)

export const knownHost = (host: string) => KNOWN.find((k) => k.is.imap.host === host)?.is

const quiet = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null)

/** The service; a string: why it can't be; null: the owner has to say where it is. */
export async function findService(address: string): Promise<Service | string | null> {
  const domain = address.slice(address.lastIndexOf('@') + 1).toLowerCase()
  const byName = <T extends { domain: RegExp }>(list: T[]) => list.find((k) => k.domain.test(domain))
  const closed = byName(CLOSED)
  if (closed) return closed.why
  const known = byName(KNOWN)
  // there the address is the login
  if (known) return { ...known.is, login: undefined }

  const hosts = (await quiet(net4mail.mx(domain))) ?? []
  const byMx = <T extends { mx?: RegExp }>(list: T[]) => list.find((k) => k.mx && hosts.some((h) => k.mx!.test(h)))
  const shut = byMx(CLOSED)
  if (shut) return shut.why
  const hosted = byMx(KNOWN)
  if (hosted) return hosted.is

  // the same list has the companies that run mail for others, by the domain of their servers
  const bases = hosts.length ? [...new Set([-3, -2].map((n) => hosts[0].split('.').slice(n).join('.')))].filter((d) => d !== domain) : []
  const said = await Promise.all([
    quiet(listed(`https://autoconfig.${domain}/mail/config-v1.1.xml?emailaddress=${encodeURIComponent(address)}`, address)),
    quiet(announced(domain)),
    ...[domain, ...bases].map((d) => quiet(listed(`https://autoconfig.thunderbird.net/v1.1/${d}`, address))),
  ])
  const found = said.find((s) => s) ?? (await usual(domain, hosts[0]))
  return found && (closedHost(found.imap.host) ?? knownHost(found.imap.host) ?? found)
}

/** Thunderbird's format, which many also have for their own domain */
async function listed(url: string, address: string): Promise<Service | null> {
  const xml = await net4mail.text(url)
  const door = (kind: string, type: string) => {
    for (const [, body] of xml?.matchAll(new RegExp(`<${kind} type="${type}">([\\s\\S]*?)</${kind}>`, 'g')) ?? []) {
      const of = (tag: string) => new RegExp(`<${tag}>\\s*([^<]*?)\\s*</${tag}>`).exec(body)?.[1] ?? ''
      const security = of('socketType')
      if (!/^(SSL|STARTTLS)$/.test(security) || !/<authentication>\s*(password-|plain|secure)/.test(body)) continue
      const fill = (s: string) => s.replace('%EMAILADDRESS%', address).replace('%EMAILLOCALPART%', address.split('@')[0]).replace('%EMAILDOMAIN%', address.split('@')[1])
      return { door: { host: fill(of('hostname')), port: Number(of('port')), ssl: security === 'SSL' }, user: fill(of('username')) }
    }
  }
  const imap = door('incomingServer', 'imap')
  const smtp = door('outgoingServer', 'smtp')
  if (!imap || !smtp) return null
  const name = /<displayShortName>\s*([^<]{1,30}?)\s*</.exec(xml!)?.[1]
  return { name: name && !name.includes('%') ? name.replace('&amp;', '&') : imap.door.host, imap: imap.door, smtp: smtp.door, user: imap.user || undefined }
}

/** RFC 6186 and 8314: the domain's own DNS names its servers */
async function announced(domain: string): Promise<Service | null> {
  const ask = async (name: string, ssl: boolean): Promise<Door | null> => {
    const [r] = (await quiet(net4mail.srv(`${name}._tcp.${domain}`))) ?? []
    // some name 465 under _submission, and there it's TLS all the same
    return r?.name && r.name !== '.' ? { host: r.name.toLowerCase(), port: r.port, ssl: ssl || at('', r.port).ssl } : null
  }
  const [imaps, imap, submissions, submission] = await Promise.all([ask('_imaps', true), ask('_imap', false), ask('_submissions', true), ask('_submission', false)])
  const [i, s] = [imaps ?? imap, submissions ?? submission]
  return i && s && { name: i.host, imap: i, smtp: s }
}

/** imap.example.com and the like, when something there answers as it should */
async function usual(domain: string, mx?: string): Promise<Service | null> {
  const [imap, smtp] = await Promise.all([openDoor([`imap.${domain}`, `mail.${domain}`, ...(mx ? [mx] : [])], 'imap'), openDoor([`smtp.${domain}`, `mail.${domain}`, ...(mx ? [mx] : [])], 'smtp')])
  return imap && smtp && { name: imap.host, imap, smtp }
}

/** The first of these names ("host" or "host:port") where a mail server answers. */
export async function openDoor(hosts: string[], kind: 'imap' | 'smtp'): Promise<Door | null> {
  const doors = hosts.flatMap((name): Door[] => {
    const [, host, port] = /^([^:]+)(?::(\d+))?$/.exec(name) ?? []
    if (!host) return []
    if (port) return [true, false].map((ssl) => ({ host, port: Number(port), ssl }))
    return kind === 'imap' ? [at(host, 993), at(host, 143)] : [at(host, 465), at(host, 587)]
  })
  const open = doors.map((d) => greets(d, kind).catch(() => false))
  for (const [i, d] of doors.entries()) if (await open[i]) return d
  return null
}

/** Nothing is told to it: its certificate has to be right, or it's only asked to start TLS later. */
async function greets(door: Door, kind: 'imap' | 'smtp'): Promise<boolean> {
  const { host, port } = door
  const s = door.ssl ? tls.connect({ host, port, ...(net.isIP(host) ? {} : { servername: host }), ca: net4mail.certificate }) : net.connect({ host, port })
  try {
    return (kind === 'imap' ? /^\* (OK|PREAUTH)/i : /^220[ -]/).test(await heard(s, 5_000))
  } finally {
    s.on('error', () => {}).destroy()
  }
}
