// Notifications on the owner's phones: an assistant wrote, needs an OK or a hand on the computer, or something went wrong.
// It waits a moment first, so what is read or answered right away never rings, and goes away on the phone once it is
// read, answered or done anywhere. igor sends them itself, encrypted (Web Push, with a key of its own): the phone's push service
// sees when, and how big.
import * as webpush from 'web-push'
import type { PhoneNews, PhonePush } from '@shared/api'
import { bus } from './bus'
import { readSecret, writeSecret } from './config'
import { getDb, kvGet, kvSet } from './db'
import { pathOf, waiting } from './http/news'
import { logger } from './log'
import type { Services } from './services'
import { cut, summary } from './threads/visible'
import { APPROVAL_TIMEOUT_MS } from './tools/approvals'

const log = logger('push')

const MINUTE = 60_000
const DAY = 86_400_000
/** who sends it, for the push service */
const SUBJECT = 'https://github.com/DaniGuardiola/igor'
/** the news the phones were told, as long as it's news */
const TOLD = 'push.told'
/** bytes: a push takes less than 4 KB */
const TEXT = 2_400
const DETAIL = 1_800
const GONE_AT_ONCE = 100

const WAIT = 5_000
/** for an OK, while somebody has that chat open: they may be reading it, or have walked away */
const WAIT_OPEN = 30_000
const RETRIES = [5_000, 30_000, 120_000, 600_000]

let keys: { publicKey: string; privateKey: string } | null = null
function pushKeys() {
  if (keys) return keys
  const saved = readSecret('push.json')
  if (saved) return (keys = JSON.parse(saved) as NonNullable<typeof keys>)
  keys = webpush.generateVAPIDKeys()
  writeSecret('push.json', JSON.stringify(keys))
  return keys
}

/** The key phones sign up for igor's notifications with. */
export const pushKey = () => pushKeys().publicKey

/** chat → how many have it open */
const open = new Map<string, number>()
export function follow(threadId: string): () => void {
  open.set(threadId, (open.get(threadId) ?? 0) + 1)
  let isOver = false
  return () => {
    if (isOver) return
    isOver = true
    const left = open.get(threadId)! - 1
    if (left) open.set(threadId, left)
    else open.delete(threadId)
  }
}

export const isFollowed = (threadId: string) => open.has(threadId)

/** … there is one that takes notifications */
export const hasPhones = () => !!getDb().prepare('SELECT 1 FROM phone WHERE push IS NOT NULL').get()

interface PushOptions {
  post?: (url: string, init: RequestInit) => Promise<Response>
  /** ms */
  wait?: number
  waitOpen?: number
  retries?: number[]
}

export function startPush(s: Services, { post = fetch, wait = WAIT, waitOpen = WAIT_OPEN, retries = RETRIES }: PushOptions = {}): () => void {
  let timer: NodeJS.Timeout | undefined
  let stopped = false
  const told = () => kvGet<string[]>(TOLD) ?? []

  async function send(phone: string, news: PhoneNews, { urgency, until }: { urgency: 'high' | 'normal'; until: number }) {
    for (let tries = 0; ; tries++) {
      if (tries) await new Promise((r) => setTimeout(r, retries[Math.min(tries, retries.length) - 1]).unref())
      const row = getDb().prepare('SELECT push FROM phone WHERE id = ?').get(phone) as { push: string | null } | undefined
      const left = Math.round((until - Date.now()) / 1000)
      if (stopped || !row?.push || left <= 0 || ('id' in news && !told().includes(news.id)) || ('ring' in news && s.voice.ringing()?.id !== news.ring.id)) return
      let status: number
      try {
        const { endpoint, method, headers, body } = webpush.generateRequestDetails(JSON.parse(row.push) as PhonePush, JSON.stringify(news), {
          vapidDetails: { subject: SUBJECT, ...pushKeys() },
          TTL: left,
          urgency,
        })
        ;({ status } = await post(endpoint, { method, headers: headers as Record<string, string>, body: new Uint8Array(body!), redirect: 'manual', signal: AbortSignal.timeout(15_000) }))
      } catch (e) {
        log.warn('a notification didn’t get out', e)
        continue
      }
      if (status >= 200 && status < 300) return
      if (status === 404 || status === 410) {
        getDb().prepare('UPDATE phone SET push = NULL WHERE id = ? AND push = ?').run(phone, row.push)
        return log.info('a phone doesn’t take notifications anymore')
      }
      log.warn(`a notification was refused (${status})`)
      if (status < 500 && status !== 429) return
    }
  }

  const tell = (news: PhoneNews, how: Parameters<typeof send>[2]) => {
    for (const { id } of getDb().prepare('SELECT id FROM phone WHERE push IS NOT NULL').all() as { id: string }[]) void send(id, news, how)
  }

  function look() {
    if (stopped) return
    const now = Date.now()
    const all = waiting(s, { answers: true })
    const known = new Set(kvGet<string[]>(TOLD) ?? all.map((w) => w.id))
    const here = new Set(all.map((w) => w.id))

    const gone = [...known].filter((id) => !here.has(id))
    // what's older came to light because something else was read
    const fresh = all
      .filter((w) => !known.has(w.id) && Date.parse(w.at) > now - DAY)
      .map((w) => ({ w, at: Date.parse(w.at) + (w.kind === 'approval' && open.has(w.agent.mainThreadId) ? waitOpen : wait) }))
    const ripe = fresh.filter((f) => f.at <= now).map((f) => f.w)
    kvSet(TOLD, [...[...known].filter((id) => here.has(id)), ...ripe.map((w) => w.id)])

    for (let i = 0; i < gone.length; i += GONE_AT_ONCE) tell({ gone: gone.slice(i, i + GONE_AT_ONCE) }, { urgency: 'normal', until: now + DAY })
    for (const w of ripe.reverse()) {
      const { name, avatar, folder = name, mainThreadId } = w.agent
      const base = { id: w.id, chat: mainThreadId, from: name, avatar, folder, path: pathOf(w), at: w.at }
      if (w.kind === 'approval') {
        const until = Date.parse(w.at) + APPROVAL_TIMEOUT_MS
        tell(
          { ...base, kind: 'approval', text: cut(w.title.replace(/[\p{L}\p{N})”]$/u, '$&?'), DETAIL / 2), detail: cut(w.detail, DETAIL), until: new Date(until).toISOString() },
          { urgency: 'high', until },
        )
      } else if (w.kind === 'todo') tell({ ...base, kind: 'message', text: cut(w.text, TEXT) }, { urgency: 'high', until: now + DAY })
      else {
        const hand = w.parts.some((p) => p.type === 'action' && p.action === 'take_over')
        tell({ ...base, kind: hand ? 'takeover' : 'message', text: summary(w.parts, TEXT) }, { urgency: 'high', until: now + DAY })
      }
    }
    // nothing happens in igor when the time of a todo comes
    soon(Math.min(MINUTE, ...fresh.filter((f) => f.at > now).map((f) => f.at - now)))
  }

  /** the earliest wins */
  let due = Infinity
  function soon(ms: number) {
    const at = Date.now() + ms
    if (timer && due <= at) return
    clearTimeout(timer)
    due = at
    timer = setTimeout(() => {
      timer = undefined
      try {
        look()
      } catch (e) {
        log.error('couldn’t see what is new for the phones', e)
      }
    }, ms)
    timer.unref()
  }

  /** the call that the phones were told of */
  let rang: string | null = null
  /** An assistant calls: that doesn't wait a moment, and neither does its end. */
  function ring() {
    const now = s.voice.ringing()
    if (stopped || now?.id === rang) return
    if (rang) tell({ gone: [rang] }, { urgency: 'high', until: Date.now() + DAY })
    rang = now?.id ?? null
    if (!now) return
    const { isLoud: _, ...ring } = now
    tell({ ring }, { urgency: 'high', until: Date.now() + MINUTE })
  }

  look()
  const off = bus.on((e) => (e.type === 'ring.changed' ? ring() : soon(50)))
  return () => {
    stopped = true
    off()
    clearTimeout(timer)
  }
}
