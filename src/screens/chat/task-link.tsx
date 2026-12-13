// The background task something in the chat comes from, or that was started there.
import { createContext, useContext } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Agent, MessageSource, Thread } from '@shared/types'
import { api } from '@client/api'
import { keys, useTasks } from '@client/queries'
import { Icon, Link, Spinner, Text, View, type IconType } from '@ui'
import { AlertCircle, CalendarClock, Eye, Hand, MessageSquare, Square, Users } from '@ui/icons'
import { Done, Line, Quiet } from './line'

/** whose chat it is */
export const ChatAgent = createContext<Agent | null>(null)
export const useChatAgent = () => useContext(ChatAgent)!

export const taskPath = (agent: Agent, id: string) => `/a/${encodeURIComponent(agent.slug)}/t/${encodeURIComponent(id)}`

/** The list has the newest run of each thing; an older one is asked for, once. */
export function useTaskTitle(id: string): string | undefined {
  const tasks = useTasks(useChatAgent().id).data
  const listed = tasks?.find((t) => t.id === id)
  const asked = useQuery({ queryKey: keys.thread(id), queryFn: () => api.thread(id), enabled: !!tasks && !listed, staleTime: Infinity }).data
  return (listed ?? asked)?.title
}

const SOURCE: Partial<Record<MessageSource, { label: string; icon: IconType }>> = {
  matrix: { label: 'via Matrix', icon: MessageSquare },
  schedule: { label: 'scheduled', icon: CalendarClock },
  watch: { label: 'from a watch', icon: Eye },
  agent: { label: 'from another assistant', icon: Users },
  takeover: { label: 'after the takeover', icon: Hand },
}

/** Where a message comes from. `href`: it can be looked at. */
export function Label({ source, text, href }: { source: MessageSource; text?: string; href?: string }) {
  const s = SOURCE[source]
  if (!s && !text) return null
  const look = 'flex-row items-center gap-1.5 self-start max-w-full'
  const inside = (
    <>
      <Icon of={s?.icon ?? Users} className="size-3 shrink-0 text-subtle-foreground" strokeWidth={2} />
      <Text className={href ? 'shrink truncate text-[12px] text-subtle-foreground hover:text-foreground' : 'text-[12px] text-subtle-foreground'}>{text ?? s?.label}</Text>
    </>
  )
  return href ? (
    <Link href={href} className={look}>
      {inside}
    </Link>
  ) : (
    <View className={look}>{inside}</View>
  )
}

export function TaskLabel({ id, source }: { id: string; source: MessageSource }) {
  return <Label source={source} text={useTaskTitle(id)} href={taskPath(useChatAgent(), id)} />
}

const took = (from: string, to: string) => {
  const s = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 1000))
  return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`
}

/** A helper, where the assistant started it: what it's on, and how it went. */
export function HelperRow({ task }: { task: Thread }) {
  const run = task.lastRun
  const going = !run || run.status === 'running' || run.status === 'waiting'
  const icon = going ? (
    <Spinner className="size-3.5 text-brand-text" />
  ) : run.status === 'done' ? (
    <Done />
  ) : run.status === 'error' ? (
    <Quiet of={AlertCircle} className="size-3.5 text-warning" />
  ) : (
    <Quiet of={Square} className="size-3 fill-current text-subtle-foreground" />
  )
  const says =
    !run || run.status === 'running'
      ? null
      : run.status === 'waiting'
        ? `waiting${run.waitingFor ? ` for ${run.waitingFor}` : ''}`
        : run.status === 'error'
          ? (run.error ?? 'failed')
          : run.status === 'stopped'
            ? 'stopped'
            : run.startedAt && run.endedAt
              ? took(run.startedAt, run.endedAt)
              : null
  return (
    <Link href={taskPath(useChatAgent(), task.id)} className="-mx-2 max-w-full self-start rounded-lg px-2 py-1 transition-colors hover:bg-accent/70">
      <Line icon={icon}>
        {task.title}
        {says ? <Text className="text-subtle-foreground"> · {says}</Text> : null}
      </Line>
    </Link>
  )
}
