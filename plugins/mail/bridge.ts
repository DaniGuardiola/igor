// Finding Proton Mail Bridge on this Mac: whether it's there and open, where it answers, and its certificate. It picks its
// ports itself, signs its own certificate, and can speak TLS from the start or after STARTTLS, so igor looks instead of asking.
import { execFile } from 'node:child_process'
import net from 'node:net'
import tls from 'node:tls'
import { apps } from '@server/open-browser'

export const BRIDGE = { id: 'com.protonmail.bridge', file: 'Proton Mail Bridge' }
export const HOST = '127.0.0.1'

export interface Door {
  port: number
  /** TLS from the start, not after STARTTLS */
  ssl: boolean
}

export interface Place {
  imap: Door
  /** null: something else has its port */
  smtp: Door | null
  /** PEM; the same one for both */
  certificate: string
}

/** offline: it's open, but closes its ports while it has no internet (or hasn't opened them yet) */
export type Missing = 'absent' | 'closed' | 'offline'

/** What the Mac says about its programs. An object, so that tests can be one. */
export const mac = {
  run: (file: string, args: string[]) => new Promise<{ ok: boolean; out: string }>((resolve) => execFile(file, args, { timeout: 5000 }, (e, out) => resolve({ ok: !e, out }))),
}

/** The ports Proton's own program listens on; null: it doesn't run. Anybody can call a program "bridge", so its signature counts. */
async function ports(): Promise<number[] | null> {
  const { out } = await mac.run('/usr/sbin/lsof', ['-nP', '-a', '-iTCP', '-sTCP:LISTEN', '-c', '/^bridge$/', '-Fpn'])
  const found = new Map<string, number[]>()
  let pid = ''
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) found.set((pid = line.slice(1)), [])
    const port = Number(/^n127\.0\.0\.1:(\d+)$/.exec(line)?.[1])
    if (port) found.get(pid)?.push(port)
  }
  for (const [id, list] of found) if ((await mac.run('/usr/bin/codesign', ['-v', '-R=anchor apple generic and certificate leaf[subject.OU] = "2SB5Z68H26"', id])).ok) return list
  return null
}

/** the first thing the other side says, or '' */
const heard = (s: net.Socket, ms: number) =>
  new Promise<string>((resolve) => {
    const done = (text: string) => {
      clearTimeout(timer)
      s.off('data', data).off('close', none).off('error', none)
      resolve(text)
    }
    const data = (d: Buffer) => done(d.toString('latin1'))
    const none = () => done('')
    const timer = setTimeout(none, ms)
    s.on('data', data).on('close', none).on('error', none)
  })

/** What answers there. Nothing secret is said, so the certificate isn't checked yet: this is where igor learns it. */
async function knock(port: number): Promise<{ kind: 'imap' | 'smtp'; door: Door; certificate: string | null } | null> {
  for (const ssl of [false, true]) {
    let s: net.Socket = ssl ? tls.connect({ host: HOST, port, rejectUnauthorized: false }) : net.connect({ host: HOST, port })
    s.on('error', () => {})
    try {
      const hello = await heard(s, 800)
      const kind = hello.startsWith('* OK') ? 'imap' : hello.startsWith('220 ') || hello.startsWith('220-') ? 'smtp' : null
      // with TLS from the start it waits for igor to speak first
      if (!kind && !hello) continue
      if (!kind) return null
      if (kind === 'imap' && !ssl) {
        s.write('a STARTTLS\r\n')
        if (!(await heard(s, 2000)).startsWith('a OK')) return null
        s = tls.connect({ socket: s, rejectUnauthorized: false })
        s.on('error', () => {})
        await new Promise<void>((resolve) => s.once('secureConnect', resolve).once('close', resolve).setTimeout(2000, resolve))
      }
      const raw = s instanceof tls.TLSSocket ? s.getPeerCertificate()?.raw : undefined
      const pem = raw ? `-----BEGIN CERTIFICATE-----\n${raw.toString('base64').replace(/.{64}(?=.)/g, '$&\n')}\n-----END CERTIFICATE-----\n` : null
      return { kind, door: { port, ssl }, certificate: pem }
    } finally {
      s.destroy()
    }
  }
  return null
}

export async function findBridge(): Promise<Place | Missing> {
  const list = await ports()
  if (!list) return (await apps.installed(BRIDGE)) ? 'closed' : 'absent'
  const found = await Promise.all(list.map(knock))
  const imap = found.find((x) => x?.kind === 'imap')
  if (!imap?.certificate) return 'offline'
  return { imap: imap.door, smtp: found.find((x) => x?.kind === 'smtp')?.door ?? null, certificate: imap.certificate }
}
