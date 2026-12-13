// Orders what the thread shows: stored messages with their approvals and run outcomes attached,
// day separators, takeovers by time, then the live turn.
import type { Approval, Message, Takeover } from '@shared/types'
import type { LiveTurn, ThreadState } from '@shared/thread-reducer'

export type TimelineItem =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'user'; key: string; message: Message; reactions: string[] }
  | { kind: 'assistant'; key: string; message: Message; approvals: Approval[]; outcome: ThreadState['outcomes'][string] | null }
  | { kind: 'system'; key: string; message: Message }
  | { kind: 'approval'; key: string; approval: Approval }
  | { kind: 'takeover'; key: string; takeover: Takeover }
  | { kind: 'outcome'; key: string; outcome: ThreadState['outcomes'][string] }
  | { kind: 'live'; key: string; live: LiveTurn; approvals: Approval[]; outcome: ThreadState['outcomes'][string] | null }

export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const today = now.toDateString()
  if (d.toDateString() === today) return 'Today'
  const y = new Date(now.getTime() - 86_400_000)
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  const sameYear = d.getFullYear() === now.getFullYear()
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: sameYear ? undefined : 'numeric' })
}

const textOf = (m: Message) => m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')

const NO_REACTIONS: string[] = []

export function buildTimeline(s: ThreadState, now = new Date()): TimelineItem[] {
  const items: TimelineItem[] = []
  const runIdsWithMessage = new Set<string>()
  // A run can store several assistant messages (tool deliveries mid-run, then its final message):
  // its approvals and outcome go with the last one, or with the live turn while it runs.
  const lastOfRun = new Map<string, string>()
  for (const m of s.messages)
    if (m.role === 'assistant' && m.runId) {
      runIdsWithMessage.add(m.runId)
      lastOfRun.set(m.runId, m.id)
    }
  const liveRun = s.live?.runId ?? null
  const carriesRun = (m: Message) => !!m.runId && m.runId !== liveRun && lastOfRun.get(m.runId) === m.id

  // A failed turn's error is stored as a message of its own: show it once, not again as the outcome.
  const told = new Set(s.messages.flatMap((m) => (m.role === 'system' && m.runId ? [`${m.runId} ${textOf(m)}`] : [])))
  const outcomeOf = (runId: string | null | undefined) => {
    const o = runId ? s.outcomes[runId] : undefined
    return o && !(o.error && told.has(`${runId} ${o.error}`)) ? o : null
  }

  const byRun = new Map<string, Approval[]>()
  const loose: Approval[] = []
  for (const a of s.approvals) {
    if (a.runId && (runIdsWithMessage.has(a.runId) || a.runId === liveRun)) {
      const list = byRun.get(a.runId) ?? []
      list.push(a)
      byRun.set(a.runId, list)
    } else loose.push(a)
  }

  // Loose approvals and takeovers are placed by time among the messages.
  type Timed = { at: string; item: TimelineItem }
  const timed: Timed[] = [
    ...loose.map((a) => ({ at: a.createdAt, item: { kind: 'approval', key: `ap-${a.id}`, approval: a } as TimelineItem })),
    ...s.takeovers.map((t) => ({ at: t.createdAt, item: { kind: 'takeover', key: `to-${t.id}`, takeover: t } as TimelineItem })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
  let ti = 0

  let lastDay = ''
  const pushDay = (iso: string) => {
    const day = new Date(iso).toDateString()
    if (day !== lastDay) {
      lastDay = day
      items.push({ kind: 'day', key: `day-${day}`, label: dayLabel(iso, now) })
    }
  }

  for (const m of s.messages) {
    // only for the assistant to read (its `context`)
    if (m.role === 'system' && !m.parts.length) continue
    // Cards from a turn stay with that turn: flush them before the next thing you said, not
    // before the assistant's reply (which is stored after the card appeared).
    if (m.role !== 'assistant') while (ti < timed.length && timed[ti].at <= m.createdAt) items.push(timed[ti++].item)
    pushDay(m.createdAt)
    if (m.role === 'user') items.push({ kind: 'user', key: m.id, message: m, reactions: s.reactions[m.id] ?? NO_REACTIONS })
    else if (m.role === 'system') items.push({ kind: 'system', key: m.id, message: m })
    else
      items.push({
        kind: 'assistant',
        key: m.id,
        message: m,
        approvals: (carriesRun(m) && byRun.get(m.runId!)) || [],
        outcome: carriesRun(m) ? outcomeOf(m.runId) : null,
      })
  }

  // An error or stop for a run that produced no message and isn't live: show the latest one.
  const orphan = Object.entries(s.outcomes)
    .filter(([runId]) => !runIdsWithMessage.has(runId) && runId !== liveRun && outcomeOf(runId))
    .pop()
  if (orphan && !s.running) items.push({ kind: 'outcome', key: `oc-${orphan[0]}`, outcome: orphan[1] })

  while (ti < timed.length) items.push(timed[ti++].item)

  if (s.live) {
    pushDay(s.live.startedAt)
    items.push({
      kind: 'live',
      key: `live-${s.live.runId ?? 'x'}`,
      live: s.live,
      approvals: (liveRun && byRun.get(liveRun)) || [],
      outcome: outcomeOf(liveRun),
    })
  }
  return items
}
