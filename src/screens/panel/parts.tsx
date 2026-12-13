// What the three parts of the panel have in common, and a task's page with them.
import type { UseQueryResult } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import type { Agent, Thread } from '@shared/types'
import { cn } from '@client/format'
import { useApprovals, useBrains, useComputer } from '@client/queries'
import { outcomeLine, type Asks, type Outcome } from '@client/tasks'
import { Expand, Icon, Link, LoadError, Press, Skeleton, Text, View, type IconType } from '@ui'
import { Bot, CalendarClock, ChevronRight, Eye } from '@ui/icons'

/** `children` once all of it is there; what's shown already stays when igor can't be reached. */
export function Loaded({ what, from, children }: { what: string; from: UseQueryResult[]; children: () => ReactNode }) {
  const missing = from.filter((q) => q.data === undefined)
  if (!missing.length) return children()
  if (missing.some((q) => q.error)) return <LoadError text={`Couldn’t load ${what}`} loading={missing.some((q) => q.isFetching)} onRetry={() => missing.forEach((q) => void q.refetch())} />
  return (
    <View className="gap-5 px-3 pt-4" label="Loading">
      {[0, 1, 2].map((i) => (
        <View key={i} className="gap-2">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/3" />
        </View>
      ))}
    </View>
  )
}

/** What this assistant's tasks may be waiting for from the owner. */
export function useAsks(agentId: string): Asks {
  return { approvals: useApprovals(agentId).data ?? [], takeover: openTakeover(useComputer().data?.takeover), brains: useBrains().data ?? [] }
}
const openTakeover = (t: Asks['takeover'] | undefined) => (t?.status === 'requested' || t?.status === 'active' ? t : null)

/** A group of rows; its name shows when there's more than one. */
export const Group = ({ title, children }: { title: string | false; children: ReactNode }) => (
  <View className="gap-0.5">
    {title ? (
      <Text heading className="px-3 pb-1 text-[12px] font-medium text-subtle-foreground">
        {title}
      </Text>
    ) : null}
    <View role="list" className="gap-0.5">
      {children}
    </View>
  </View>
)

export const ROW = 'group min-h-13 flex-row items-center gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-accent'

export const KIND = { schedule: CalendarClock, watch: Eye, helper: Bot } satisfies Record<string, IconType>

const TONE: Record<Outcome['tone'], string> = {
  needs: 'text-warning-foreground',
  working: 'text-brand-text',
  problem: 'text-destructive',
  quiet: 'text-muted-foreground',
}

/** A task: what it is, and what came of it. Without a title it's one of several runs. */
export function TaskRow({ agent, task, asks, now, title }: { agent: Agent; task: Thread; asks: Asks; now: number; title?: string }) {
  const { tone, text } = outcomeLine(task, asks, now)
  return (
    <View role="listitem">
      <Link href={`/a/${agent.slug}/t/${task.id}`} className={cn(ROW, !title && 'min-h-10')}>
        {title ? <Icon of={KIND[task.from?.kind ?? 'helper']} className="size-[18px] shrink-0 text-muted-foreground" /> : null}
        <View className="min-w-0 flex-1">
          {title ? <Text className="truncate text-[14px] leading-snug">{title}</Text> : null}
          <Text className={cn('truncate text-[12.5px]', !title && 'text-[13.5px]', TONE[tone])}>{text}</Text>
        </View>
        <Icon of={ChevronRight} className="size-4 shrink-0 text-subtle-foreground" />
      </Link>
    </View>
  )
}

/** The words it runs with. */
export function Asked({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <View className="border-t border-border pt-3">
      <Press onPress={() => setOpen((o) => !o)} expanded={open} className="group min-h-9 flex-row items-center gap-1.5 self-start rounded-lg">
        <View className={cn('transition-transform', open && 'rotate-90')}>
          <Icon of={ChevronRight} className="size-3.5 text-muted-foreground group-hover:text-foreground" strokeWidth={2} />
        </View>
        <Text className="text-[13.5px] text-muted-foreground group-hover:text-foreground">What they were asked</Text>
      </Press>
      <Expand open={open}>
        <Text className="pt-1 pb-2 text-[14px] leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">{text}</Text>
      </Expand>
    </View>
  )
}
