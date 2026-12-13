// A background task: what came of it first, then how it got there, and last what it was asked.
import { useMemo, useState } from 'react'
import type { Agent, Approval, Thread } from '@shared/types'
import { humanError } from '@client/api'
import type { ThreadController } from '@client/use-thread'
import { cn } from '@client/format'
import { useSent } from '@client/queries'
import { outcomeOf, taskStory } from '@client/tasks'
import { Expand, Icon, LoadError, Markdown, Press, Skeleton, Text, View } from '@ui'
import { ChevronRight } from '@ui/icons'
import { ProblemCard } from './chat/action-card'
import { ApprovalCard } from './chat/approval-card'
import { AssistantMessage, Files, WorkingIndicator } from './chat/messages'
import { TakeoverCard } from './chat/takeover-card'
import { ChatAgent } from './chat/task-link'
import { useAsks } from './panel/parts'

export function TaskStory({ agent, task, thread }: { agent: Agent; task: Thread; thread: ThreadController }) {
  const { state } = thread
  const asks = useAsks(agent.id)
  const sent = useSent(task.id)
  const { result, fix, steps, answered, asked } = useMemo(() => taskStory(state, sent.data ?? [], task.from?.kind === 'helper'), [state, sent.data, task.from?.kind])
  if (thread.loadError) return <LoadError text={thread.loadError} onRetry={thread.reload} />
  if (sent.isLoadingError) return <LoadError text={humanError(sent.error)} onRetry={() => void sent.refetch()} />
  if (!state.loaded || !sent.data)
    return (
      <View className="gap-2.5" label="Loading">
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-9/12" />
        <Skeleton className="h-4 w-10/12" />
      </View>
    )

  const working = state.running
  const came = outcomeOf(task, asks)
  const card = (a: Approval) => <ApprovalCard key={a.id} approval={a} threadId={thread.id} onResolve={(ok, always) => thread.resolveApproval(a.id, ok, always)} />
  return (
    <ChatAgent value={agent}>
      <View className="gap-6">
        {state.approvals.filter((a) => a.status === 'pending').map(card)}
        {state.takeovers.map((t) => (t.status === 'requested' || t.status === 'active' ? <TakeoverCard key={t.id} takeover={t} agentName={agent.name} /> : null))}
        {came.tone === 'problem' || came.fix ? <ProblemCard text={task.lastRun?.error ?? came.text} action={came.fix ?? fix ?? undefined} /> : null}
        {result.length ? (
          <View className="gap-4">
            {result.map(({ text, files }, i) => (
              <View key={i} className="gap-2">
                <Files files={files} />
                {text ? <Markdown text={text} /> : null}
              </View>
            ))}
          </View>
        ) : !working && !came.fix && (came.tone === 'quiet' || came.tone === 'working') ? (
          <Text className="text-[15px] text-muted-foreground">{came.text}</Text>
        ) : null}
        {steps.length || answered.length || (working && came.tone !== 'needs') ? (
          <View className="gap-1">
            {steps.length || answered.length ? (
              <AssistantMessage
                message={null}
                parts={steps}
                isFirst={false}
                live={working}
                failed={task.lastRun?.status === 'error'}
                showsTime={false}
                answers={answered.length ? answered.map(card) : null}
              />
            ) : null}
            {working && came.tone !== 'needs' && (!steps.length || state.activity) ? <WorkingIndicator activity={state.activity} /> : null}
          </View>
        ) : null}
        {asked ? <Asked text={asked} /> : null}
      </View>
    </ChatAgent>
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
        <Text className="text-[13.5px] text-muted-foreground group-hover:text-foreground">What they were asked</Text>
      </Press>
      <Expand open={open}>
        <Text className="pt-1 pb-2 text-[14px] leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">{text}</Text>
      </Expand>
    </View>
  )
}
