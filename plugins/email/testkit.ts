// A mail server for tests, in memory: as much of IMAP and SMTP as igor speaks, and lines that can be cut.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import type net from 'node:net'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'

interface Mail {
  uid: number
  flags: Set<string>
  labels: Set<string>
  at: Date
  raw: Buffer
}
interface Folder {
  use: string
  validity: number
  next: number
  mails: Mail[]
}
type Token = string | Token[]

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const internalDate = (d: Date) => `${String(d.getUTCDate()).padStart(2, ' ')}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} ${d.toISOString().slice(11, 19)} +0000`

/** one command's words: atoms, "quoted", and (lists); literals come as \0<n>\0 */
function words(text: string, literals: Buffer[]): Token[] {
  const out: Token[][] = [[]]
  for (const [, open, close, quoted, literal, atom] of text.matchAll(/(\()|(\))|"((?:[^"\\]|\\.)*)"|\0(\d+)\0|((?:[^\s()"\0[]|\[[^\]]*\])+)/g)) {
    if (open) out.unshift([])
    else if (close) {
      const list = out.shift()!
      out[0].push(list)
    } else out[0].push(quoted !== undefined ? quoted.replace(/\\(.)/g, '$1') : literal ? literals[Number(literal)].toString('latin1') : atom)
  }
  return out[0]
}

const inSet = (set: string, n: number, last: number) =>
  set.split(',').some((part) => {
    const [a, b = a] = part.split(':').map((x) => (x === '*' ? last : Number(x)))
    return n >= Math.min(a, b) && n <= Math.max(a, b)
  })

function header(m: Mail, name: string): string {
  const head = m.raw
    .toString('latin1')
    .split('\r\n\r\n')[0]
    .replace(/\r\n[ \t]+/g, ' ')
  return new RegExp(`^${name}:[ \\t]*(.*)$`, 'im').exec(head)?.[1] ?? ''
}
const quote = (s: string) => (s ? `"${s.replace(/["\\]/g, '\\$&')}"` : 'NIL')
const addresses = (s: string) => {
  const all = [...s.matchAll(/(?:"?([^"<>,]*?)"?\s*<([^<>\s]+)@([^<>\s]+)>|([^\s,<>]+)@([^\s,<>]+))/g)]
  return all.length ? `(${all.map(([, name = '', a, b, c, d]) => `(${quote(name.trim())} NIL ${quote(a ?? c)} ${quote(b ?? d)})`).join('')})` : 'NIL'
}
const envelope = (m: Mail) =>
  `(${[
    quote(header(m, 'Date')),
    quote(header(m, 'Subject')),
    ...['From', 'From', 'Reply-To', 'To', 'Cc', 'Bcc'].map((h) => addresses(header(m, h) || (h === 'Reply-To' ? header(m, 'From') : ''))),
    quote(header(m, 'In-Reply-To')),
    quote(header(m, 'Message-ID')),
  ].join(' ')})`

function matches(m: Mail, query: Token[], last: number): boolean {
  const q = [...query]
  const key = (): boolean => {
    const k = q.shift()!
    if (Array.isArray(k)) return matches(m, k, last)
    const text = () => String(q.shift()).toLowerCase()
    const day = () => new Date(`${String(q.shift())} UTC`)
    switch (k.toUpperCase()) {
      case 'ALL':
        return true
      case 'CHARSET':
        return !!q.shift()
      case 'NOT':
        return !key()
      case 'OR': {
        const [a, b] = [key(), key()]
        return a || b
      }
      case 'SEEN':
        return m.flags.has('\\Seen')
      case 'UNSEEN':
        return !m.flags.has('\\Seen')
      case 'FLAGGED':
        return m.flags.has('\\Flagged')
      case 'SINCE':
        return m.at >= day()
      case 'BEFORE':
        return m.at < day()
      case 'UID':
        return inSet(String(q.shift()), m.uid, last)
      case 'HEADER':
        return header(m, String(q.shift())).toLowerCase().includes(text())
      case 'BODY':
        return m.raw.toString('latin1').split('\r\n\r\n').slice(1).join().toLowerCase().includes(text())
      case 'FROM':
      case 'TO':
      case 'SUBJECT':
        return header(m, k).toLowerCase().includes(text())
      default:
        throw new Error(`search: ${k}`)
    }
  }
  while (q.length) if (!key()) return false
  return true
}

export interface Sent {
  from: string
  to: string[]
  raw: string
}

export async function mailServer(capabilities = 'MOVE UIDPLUS SPECIAL-USE LIST-STATUS') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-email-'))
  const at = (name: string) => path.join(dir, name)
  const request = ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost']
  execFileSync('openssl', [...request, '-keyout', at('key'), '-out', at('cert')], { stdio: 'ignore' })
  const own = { key: fs.readFileSync(at('key'), 'utf8'), cert: fs.readFileSync(at('cert'), 'utf8') }
  fs.rmSync(dir, { recursive: true, force: true })

  const lines = new Set<net.Socket>()
  const folders = new Map<string, Folder>()
  const it = {
    capabilities,
    user: 'sam@example.com',
    password: 'app-pass',
    certificate: own.cert,
    /** none: it's there, but nobody gets in */
    mode: 'up' as 'up' | 'down' | 'silent',
    folders,
    /** what igor asked of it, without the tag */
    asked: [] as string[],
    sent: [] as Sent[],
    /** SMTP turns these down */
    unknown: [] as string[],
    /** Gmail and others keep what's sent themselves */
    keepsSent: false,
    ports: { imap: 0, smtp: 0 },
    folder(name: string, use = '') {
      folders.set(name, { use, validity: folders.size + 1, next: 1, mails: [] })
    },
    add(raw: string | Buffer, { folder = 'INBOX', flags = [] as string[], labels = [] as string[], at = new Date() } = {}) {
      const f = folders.get(folder)!
      const mail: Mail = { uid: f.next++, flags: new Set(flags), labels: new Set(labels), at, raw: Buffer.from(raw) }
      f.mails.push(mail)
      return mail
    },
    /** what's in a folder, by subject */
    subjects: (folder: string) => folders.get(folder)!.mails.map((m) => header(m, 'Subject')),
    cut() {
      for (const s of lines) s.destroy()
    },
    async close() {
      it.cut()
      await Promise.all([imap, smtp].map((s) => new Promise((r) => s.close(r))))
    },
  }
  it.folder('INBOX')
  it.folder('Sent', '\\Sent')
  it.folder('Drafts', '\\Drafts')
  it.folder('Junk', '\\Junk')
  it.folder('Trash', '\\Trash')

  const listen = async (greet: (s: net.Socket) => void) => {
    const server = tls.createServer(own, (s) => {
      s.on('error', () => {}).on('close', () => lines.delete(s))
      lines.add(s)
      if (it.mode === 'down') s.destroy()
      else greet(s)
    })
    server.on('tlsClientError', () => {})
    await new Promise<void>((r) => server.listen(0, 'localhost', r))
    return server
  }

  const imap = await listen((s) => {
    let open: { name: string; folder: Folder; told: number } | null = null
    const say = (line: string) => s.write(`${line}\r\n`, 'latin1')
    const tell = () => {
      if (open && open.folder.mails.length !== open.told) say(`* ${(open.told = open.folder.mails.length)} EXISTS`)
    }
    const status = (name: string, f: Folder, items: Token[]) => {
      const values: Record<string, number> = {
        MESSAGES: f.mails.length,
        UNSEEN: f.mails.filter((m) => !m.flags.has('\\Seen')).length,
        UIDNEXT: f.next,
        UIDVALIDITY: f.validity,
      }
      say(`* STATUS ${quote(name)} (${items.map((i) => `${String(i)} ${values[String(i)]}`).join(' ')})`)
    }

    let done = 'done'
    /** null: done; otherwise why not */
    function run(command: string, a: Token[], literals: Buffer[]): string | null {
      const name = String(a[0])
      switch (command) {
        case 'CAPABILITY':
          say(`* CAPABILITY IMAP4rev1 ${it.capabilities}`)
          return null
        case 'LOGIN':
          return a[0] === it.user && a[1] === it.password ? null : '[AUTHENTICATIONFAILED] no'
        case 'NOOP':
        case 'ID':
        case 'CLOSE':
        case 'UNSELECT':
        case 'SUBSCRIBE':
          return null
        case 'LOGOUT':
          setImmediate(() => s.end())
          return null
        case 'LIST': {
          const back = a[a.findIndex((x) => x === 'RETURN') + 1]
          const ask = Array.isArray(back) ? back[back.indexOf('STATUS') + 1] : null
          for (const [n, f] of a[1] === '' ? [] : folders) {
            say(`* LIST (${f.use}) "/" ${quote(n)}`)
            if (Array.isArray(ask)) status(n, f, ask)
          }
          return null
        }
        case 'STATUS':
          status(name, folders.get(name)!, a[1] as Token[])
          return null
        case 'CREATE':
          if (folders.has(name)) return '[ALREADYEXISTS] it’s there'
          it.folder(name)
          return null
        case 'SELECT':
        case 'EXAMINE': {
          const folder = folders.get(name)
          if (!folder) return '[NONEXISTENT] no such folder'
          open = { name, folder, told: folder.mails.length }
          say(`* ${open.told} EXISTS`)
          say(`* OK [UIDVALIDITY ${folder.validity}] ok`)
          say(`* OK [UIDNEXT ${folder.next}] ok`)
          say(`* OK [PERMANENTFLAGS (${command === 'SELECT' ? '\\Answered \\Flagged \\Deleted \\Seen \\Draft \\*' : ''})] ok`)
          done = command === 'SELECT' ? '[READ-WRITE] done' : '[READ-ONLY] done'
          return null
        }
        case 'APPEND':
          done = `[APPENDUID ${folders.get(name)!.validity} ${folders.get(name)!.next}] done`
          it.add(literals.at(-1)!, { folder: name, flags: (a.find(Array.isArray) ?? []) as string[] })
          return null
      }
      if (!open) return `[CLIENTBUG] ${command}: no folder is open`
      const { folder } = open
      const last = folder.mails.at(-1)?.uid ?? 0
      const chosen = () => folder.mails.filter((m) => inSet(name, m.uid, last))
      switch (command) {
        case 'UID SEARCH':
          say(
            `* SEARCH ${folder.mails
              .filter((m) => matches(m, a, last))
              .map((m) => m.uid)
              .join(' ')}`.trim(),
          )
          return null
        case 'FETCH':
        case 'UID FETCH':
          folder.mails.forEach((m, i) => {
            if (!inSet(name, command === 'FETCH' ? i + 1 : m.uid, command === 'FETCH' ? folder.mails.length : last)) return
            const got = [a[1]].flat().map((item) => {
              const what = String(item)
              const part = (text: Buffer) => `${what.replace('.PEEK', '')} {${text.length}}\r\n${text.toString('latin1')}`
              if (what === 'UID') return `UID ${m.uid}`
              if (what === 'FLAGS') return `FLAGS (${[...m.flags].join(' ')})`
              if (what === 'X-GM-MSGID') return `X-GM-MSGID ${m.uid}`
              if (what === 'X-GM-LABELS') return `X-GM-LABELS (${[...m.labels].map(quote).join(' ')})`
              if (what === 'INTERNALDATE') return `INTERNALDATE "${internalDate(m.at)}"`
              if (what === 'ENVELOPE') return `ENVELOPE ${envelope(m)}`
              const fields = /HEADER\.FIELDS \(([^)]*)\)/i.exec(what)?.[1].split(' ')
              if (fields) return part(Buffer.from(`${fields.flatMap((h) => (header(m, h) ? `${h}: ${header(m, h)}\r\n` : [])).join('')}\r\n`, 'latin1'))
              if (what.startsWith('BODY')) return part(m.raw)
              throw new Error(`fetch: ${what}`)
            })
            say(`* ${i + 1} FETCH (${got.join(' ')})`)
          })
          return null
        case 'UID STORE': {
          const [, how, list] = a as [string, string, Token[]]
          for (const m of chosen())
            for (const f of [list].flat()) {
              const set = how.includes('LABELS') ? m.labels : m.flags
              if (how.startsWith('-')) set.delete(String(f))
              else set.add(String(f))
            }
          return null
        }
        case 'UID COPY':
        case 'UID MOVE': {
          const to = folders.get(String(a[1]))
          if (!to) return '[TRYCREATE] no such folder'
          for (const m of chosen()) to.mails.push({ ...m, uid: to.next++, flags: new Set(m.flags) })
          if (command === 'UID COPY') return null
          gone(chosen())
          return null
        }
        case 'UID EXPUNGE':
          gone(chosen().filter((m) => m.flags.has('\\Deleted')))
          return null
        case 'EXPUNGE':
          gone(folder.mails.filter((m) => m.flags.has('\\Deleted')))
          return null
      }
      return `what is ${command}?`

      function gone(mails: Mail[]) {
        for (const m of mails) {
          const i = folder.mails.indexOf(m)
          folder.mails.splice(i, 1)
          say(`* ${i + 1} EXPUNGE`)
        }
        open!.told = folder.mails.length
      }
    }

    let buffer = Buffer.alloc(0)
    let text = ''
    let literals: Buffer[] = []
    let idle = ''
    s.on('data', (d: Buffer) => {
      if (it.mode === 'silent') return
      buffer = Buffer.concat([buffer, d])
      for (let end = buffer.indexOf('\r\n'); end >= 0; end = buffer.indexOf('\r\n')) {
        const line = buffer.subarray(0, end).toString('latin1')
        const literal = /\{(\d+)\}$/.exec(line)
        if (literal) {
          const size = Number(literal[1])
          if (buffer.length < end + 2 + size) {
            // the rest comes when it's asked for
            if (buffer.length === end + 2) say('+ go on')
            return
          }
          text += `${line.slice(0, literal.index)}\0${literals.length}\0`
          literals.push(Buffer.from(buffer.subarray(end + 2, end + 2 + size)))
          buffer = buffer.subarray(end + 2 + size)
          continue
        }
        buffer = buffer.subarray(end + 2)
        text += line
        if (idle) {
          say(`${idle} OK enough`)
          idle = text = ''
          continue
        }
        const [, tag, command, rest] = /^(\S+) ((?:UID )?\S+) ?(.*)$/s.exec(text)!
        it.asked.push(text.slice(tag.length + 1))
        const given = literals
        text = ''
        literals = []
        if (command.toUpperCase() === 'IDLE') {
          idle = tag
          say('+ idling')
          continue
        }
        done = 'done'
        const no = run(command.toUpperCase(), words(rest, given), given)
        tell()
        say(no ? `${tag} NO ${no}` : `${tag} OK ${done}`)
      }
    })
    say('* OK hello')
  })

  const smtp = await listen((s) => {
    const say = (line: string) => s.write(`${line}\r\n`)
    let now: Sent = { from: '', to: [], raw: '' }
    let body = false
    let text = ''
    s.on('data', (d: Buffer) => {
      text += d.toString('latin1')
      for (let end = text.indexOf('\r\n'); end >= 0; end = text.indexOf('\r\n')) {
        const line = text.slice(0, end)
        text = text.slice(end + 2)
        if (body && line !== '.') now.raw += `${line.replace(/^\./, '')}\r\n`
        else if (body) {
          body = false
          it.sent.push(now)
          if (it.keepsSent) it.add(Buffer.from(now.raw, 'latin1'), { folder: 'Sent', flags: ['\\Seen'] })
          now = { from: '', to: [], raw: '' }
          say('250 taken')
        } else if (line.startsWith('EHLO')) say('250-localhost\r\n250 AUTH PLAIN')
        else if (line.startsWith('AUTH')) say(Buffer.from(line.split(' ')[2], 'base64').toString() === `\0${it.user}\0${it.password}` ? '235 in' : '535 no')
        else if (line.startsWith('MAIL')) {
          now.from = /<(.*)>/.exec(line)![1]
          say('250 ok')
        } else if (line.startsWith('RCPT')) {
          const to = /<(.*)>/.exec(line)![1]
          if (it.unknown.includes(to)) say('550 No such user')
          else {
            now.to.push(to)
            say('250 ok')
          }
        } else if (line === 'DATA') {
          body = true
          say('354 go on')
        } else say('250 ok')
      }
    })
    say('220 hello')
  })
  it.ports = { imap: (imap.address() as AddressInfo).port, smtp: (smtp.address() as AddressInfo).port }
  return it
}
