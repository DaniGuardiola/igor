// What igor did by itself: what came of it, in words, and what a task's page shows.
import { parseArgs, normalizeToolName } from '@shared/tool-labels'
import { asNotes, type ThreadState } from '@shared/thread-reducer'
import type { ActionPart, Approval, BrainStatus, MessagePart, Takeover, TaskRun, Thread } from '@shared/types'
import { formatAgo } from './format'

/** "40 s", "3 min", "1 h 5 min" */
export function lasted(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s} s`
  const min = Math.floor(s / 60)
  if (min < 60) return `${min} min`
  return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${Math.floor(min / 60)} h`
}

/** what a task may wait for from the owner */
export interface Asks {
  approvals: Approval[]
  takeover: Takeover | null
  brains: BrainStatus[]
}

export interface Outcome {
  tone: 'needs' | 'working' | 'problem' | 'quiet'
  text: string
  /** what it takes to go on */
  fix?: ActionPart
}

const noStop = (s: string) => s.replace(/\.$/, '')
/** it goes, or will */
export const isGoing = (t: Thread) => t.lastRun?.status === 'running' || t.lastRun?.status === 'waiting'
export const canRetry = (t: Thread) => t.lastRun?.status === 'error' || t.lastRun?.status === 'stopped'

function waitingFor(run: TaskRun, brains: BrainStatus[]): Outcome {
  const brain = brains.find((b) => b.name === run.waitingFor)
  if (brain?.state === 'signed_out')
    return { tone: 'needs', text: `${brain.name} is signed out · waiting`, fix: { type: 'action', action: 'sign_in_brain', target: brain.id, title: `Sign in to ${brain.name}` } }
  return { tone: 'working', text: run.waitingFor ? `Waiting for ${run.waitingFor}` : 'Waiting its turn' }
}

/** What came of a task's last run: "Wrote to you", "Claude is signed out". */
export function outcomeOf(t: Thread, asks: Asks): Outcome {
  const run = t.lastRun
  const approval = asks.approvals.find((a) => a.threadId === t.id)
  if (approval) return { tone: 'needs', text: `Needs your OK · ${approval.title}` }
  if (asks.takeover?.threadId === t.id) return { tone: 'needs', text: 'Needs your hands' }
  switch (run?.status) {
    case 'waiting':
      return waitingFor(run, asks.brains)
    case 'running':
      return { tone: 'working', text: 'Working' }
    case 'stopped':
      return { tone: 'quiet', text: 'Stopped' }
    case 'error':
      return { tone: 'problem', text: noStop(run.error ?? 'Ran into a problem') }
    case 'done':
      // a helper tells the assistant that started it
      return { tone: 'quiet', text: run.sentToUser ? 'Wrote to you' : t.from?.kind === 'helper' ? 'Done' : 'Nothing to say' }
    case undefined:
      return { tone: 'quiet', text: '' }
  }
}

/** … and when, or for how long: "Wrote to you · 8:02", "Working · 3 min" */
export function outcomeLine(t: Thread, asks: Asks, now: number): Outcome {
  const { tone, text } = outcomeOf(t, asks)
  const run = t.lastRun
  const time = run?.status === 'running' && tone === 'working' ? run.startedAt && lasted(now - Date.parse(run.startedAt)) : isGoing(t) ? null : formatAgo(run?.endedAt, now)
  return { tone, text: [text, time].filter(Boolean).join(' · ') }
}

export interface Groups {
  needs: Thread[]
  working: Thread[]
  recent: Thread[]
}

/** One for each schedule, watch and helper: the run that needs the owner, or that goes, or else the last one. `tasks`: newest first. */
export function groupTasks(tasks: Thread[], asks: Asks): Groups {
  const groupOf = (t: Thread): keyof Groups => (outcomeOf(t, asks).tone === 'needs' ? 'needs' : isGoing(t) ? 'working' : 'recent')
  const groups: Groups = { needs: [], working: [], recent: [] }
  const seen = new Set<string>()
  const sorted = [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  for (const group of ['needs', 'working', 'recent'] as const)
    for (const t of sorted) {
      const of = t.from?.id ?? t.id
      if (seen.has(of) || groupOf(t) !== group) continue
      seen.add(of)
      groups[group].push(t)
    }
  return groups
}

export interface TaskStory {
  /** what it wrote to the owner, or a helper's report */
  result: string[]
  /** what puts a problem right */
  fix: ActionPart | null
  /** what it did, and its notes */
  steps: MessagePart[]
  asked: string | null
}

type Told = Pick<ThreadState, 'messages' | 'live' | 'hasMore'>

/** What a task's page shows: its last run, when it was tried more than once. */
export function taskStory({ messages, live, hasMore }: Told, isHelper: boolean): TaskStory {
  const first = messages[0]
  const asked = !hasMore && first?.role === 'user' ? first.parts.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('\n\n') : null
  const runId = live?.runId ?? messages.findLast((m) => m.runId)?.runId
  const from = messages.findIndex((m) => m.runId === runId)
  const last = live && from < 0 ? [] : messages.slice(Math.max(0, from))
  const did = [...last.filter((m) => m.role === 'assistant').flatMap((m) => m.parts), ...(live?.parts ?? [])]
  const fix = last.flatMap((m) => (m.role === 'system' ? m.parts : [])).findLast((p) => p.type === 'action') ?? null

  const result: string[] = []
  const steps: MessagePart[] = []
  for (const p of did) {
    const sent = p.type === 'tool' && p.status === 'done' && normalizeToolName(p.name) === 'send_to_user' ? parseArgs(p.args) : null
    if (typeof sent?.text === 'string' && sent.text.trim()) result.push(sent.text)
    // what files it sent is in the step
    if (!sent || Array.isArray(sent.files)) steps.push(p)
  }
  const report = steps.at(-1)
  if (isHelper && !live && !result.length && report?.type === 'text' && !report.private) {
    steps.pop()
    result.push(report.text)
  }
  return { result, fix, steps: asNotes(steps), asked }
}
