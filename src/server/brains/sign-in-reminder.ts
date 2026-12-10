// A provider's sign-in that ends by itself (Claude's, about a month after it was made) is said in an assistant's chat a
// week before and the day before, so it reaches the owner's phone too, not only igor's settings. Once each.
import type { Agent, BrainStatus } from '@shared/types'
import { bus } from '../bus'
import { settings } from '../config'
import { kvGet, kvSet } from '../db'
import { logger } from '../log'
import { ownerTimezone } from '../owner'
import type { Services } from '../services'

const log = logger('brains')
const DAY = 86_400_000
const KEY = 'brains.signInReminders'
/** closest first: igor off for the week before says only the day before */
const STAGES = [
  { id: 'day', before: DAY },
  { id: 'week', before: 7 * DAY },
] as const

/** What to say about this sign-in now, and how to remember it was said; null: nothing (now, or anymore). */
export function reminderFor(b: BrainStatus, now: number, said: readonly string[], o: { url: string; timeZone: string }): { key: string; text: string } | null {
  const ends = b.account?.kind === 'subscription' && b.account.endsAt ? Date.parse(b.account.endsAt) : NaN
  if (Number.isNaN(ends) || now >= ends) return null
  const stage = STAGES.find((s) => now >= ends - s.before)
  if (!stage) return null
  const key = `${b.id} ${b.account!.endsAt} ${stage.id}`
  if (said.includes(key)) return null
  const date = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: o.timeZone }).format(ends)
  const when = stage.id === 'day' ? 'within a day' : `on ${date}`
  return { key, text: `${b.name}’s sign-in ends ${when}. Sign in again here: ${o.url}/settings#brains` }
}

/** whose chat says it: one that thinks with it, the one on Matrix if there is one */
export function whoSays(agents: Agent[], brain: BrainStatus['id'], onMatrix: (a: Agent) => boolean): Agent | null {
  const mine = agents.filter((a) => !a.setup && a.brain === brain)
  return mine.find(onMatrix) ?? mine[0] ?? null
}

export function startSignInReminders(s: Services, now = Date.now): () => void {
  let busy = false
  const check = async () => {
    if (busy) return
    busy = true
    try {
      const said = kvGet<string[]>(KEY) ?? []
      for (const b of await s.brains.status()) {
        const r = reminderFor(b, now(), said, { url: settings().publicUrl, timeZone: ownerTimezone() })
        if (!r) continue
        const agent = whoSays(s.agents.list(), b.id, (a) => !!s.matrix.status(a.id)?.roomId)
        if (!agent) continue
        s.conversation.deliver(agent.mainThreadId, { role: 'system', parts: [{ type: 'text', text: r.text }], source: 'system', push: true })
        said.push(r.key)
        kvSet(KEY, said.slice(-20))
        log.info(`told ${agent.slug} that ${b.name}'s sign-in ends soon`)
      }
    } catch (e) {
      log.warn('could not check when sign-ins end', e)
    } finally {
      busy = false
    }
  }
  const timer = setInterval(() => void check(), 3 * 60 * 60_000)
  timer.unref()
  const off = bus.on((e) => {
    if (e.type === 'brains.changed') void check()
  })
  void check()
  return () => {
    clearInterval(timer)
    off()
  }
}
