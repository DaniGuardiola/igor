// A background task: what came of it first, then how it got there, and last what it was asked.
import { useMemo, useState } from 'react'
import type { Agent, Thread } from '@shared/types'
import type { ThreadController } from '@client/use-thread'
import { cn } from '@client/format'
import { outcomeOf, taskStory } from '@client/tasks'
import { Expand, Icon, LoadError, Markdown, Press, Skeleton, Text, View } from '@ui'
import { ChevronRight } from '@ui/icons'
import { ActionCard, AgentSlug } from './chat/action-card'
import { ChatItem } from './chat/item'
import { AssistantParts, OutcomeMarker, WorkingIndicator } from './chat/messages'
import { TakeoverCard } from './chat/takeover-card'
import { useAsks } from './panel/parts'

export function TaskStory({ agent, task, thread }: { agent: Agent; task: Thread; thread: ThreadController }) {
  const { state } = thread
  const asks = useAsks(agent.id)
  const { result, fix, steps, asked } = useMemo(() => taskStory(state, task.from?.kind === 'helper'), [state, task.from?.kind])
  if (thread.loadError) return <LoadError text={thread.loadError} onRetry={thread.reload} />
  if (!state.loaded)
    return (
      <View className="gap-2.5" label="Loading">
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-9/12" />
        <Skeleton className="h-4 w-10/12" />
      </View>
    )

  const working = state.running
  const came = outcomeOf(task, asks)
  const right = came.fix ?? fix
  return (
    <AgentSlug value={agent.slug}>
      <View className="gap-6">
        {state.approvals.map((approval) =>
          approval.status === 'pending' ? <ChatItem key={approval.id} item={{ kind: 'approval', key: approval.id, approval }} thread={thread} agent={agent} /> : null,
        )}
        {state.takeovers.map((t) => (t.status === 'requested' || t.status === 'active' ? <TakeoverCard key={t.id} takeover={t} agentName={agent.name} /> : null))}
        {came.tone === 'problem' || came.fix ? (
          <View className="gap-3">
            <OutcomeMarker status="error" error={task.lastRun?.error ?? came.text} />
            {right ? <ActionCard part={right} /> : null}
          </View>
        ) : null}
        {result.length ? (
          <View className="gap-4">
            {result.map((text, i) => (
              <Markdown key={i} text={text} />
            ))}
          </View>
        ) : !working && !came.fix && (came.tone === 'quiet' || came.tone === 'working') ? (
          <Text className="text-[15px] text-muted-foreground">{came.text}</Text>
        ) : null}
        {steps.length || (working && came.tone !== 'needs') ? (
          <View className="gap-1">
            {steps.length ? <AssistantParts parts={steps} live={working} streaming={working} /> : null}
            {working && came.tone !== 'needs' && (!steps.length || state.activity) ? <WorkingIndicator activity={state.activity} /> : null}
          </View>
        ) : null}
        {asked ? <Asked text={asked} /> : null}
      </View>
    </AgentSlug>
  )
}

function Asked({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <View className="border-t border-border pt-3">
      <Press onPress={() => setOpen((o) => !o)} expanded={open} className="group min-h-9 flex-row items-center gap-1.5 self-start rounded-lg">
        <View className={cn('transition-transform', open && 'rotate-90')}>
          <Icon of={ChevronRight} className="size-3.5 text-muted-foreground group-hover:text-foreground" strokeWidth={2} />
        </View>
        <Text className="text-[13.5px] text-muted-foreground group-hover:text-foreground">What it was asked</Text>
      </Press>
      <Expand open={open}>
        <Text className="pt-1 pb-2 text-[14px] leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">{text}</Text>
      </Expand>
    </View>
  )
}
