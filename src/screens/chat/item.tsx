import { asNotes } from '@shared/thread-reducer'
import type { Agent, Approval } from '@shared/types'
import type { TimelineItem } from '@client/timeline'
import type { ThreadController } from '@client/use-thread'
import { View } from '@ui'
import { AgentSlug } from './action-card'
import { ApprovalCard } from './approval-card'
import { AssistantParts, DayMarker, OutcomeMarker, SystemMarker, UserMessage, WorkingIndicator, type SentAt } from './messages'
import { TakeoverCard } from './takeover-card'

interface ItemProps {
  item: TimelineItem
  thread: ThreadController
  agent: Agent
  SentAt?: SentAt
}

/** One thing in a chat, whatever list it is in. */
export function ChatItem(props: ItemProps) {
  return (
    <AgentSlug value={props.agent.slug}>
      <Item {...props} />
    </AgentSlug>
  )
}

function Item({ item, thread, agent, SentAt }: ItemProps) {
  switch (item.kind) {
    case 'day':
      return <DayMarker label={item.label} />
    case 'user':
      return <UserMessage message={item.message} reactions={item.reactions} SentAt={SentAt} />
    case 'system':
      return <SystemMarker message={item.message} />
    case 'assistant':
      return (
        <AssistantParts
          parts={item.message.parts}
          source={item.message.source}
          after={
            item.approvals.length || item.outcome ? (
              <>
                {item.approvals.map((a) => (
                  <View key={a.id} className={pending(a) ? 'mt-3' : 'mt-1.5'}>
                    <Answer approval={a} thread={thread} />
                  </View>
                ))}
                {item.outcome ? <OutcomeMarker {...item.outcome} /> : null}
              </>
            ) : null
          }
        />
      )
    case 'approval':
      return (
        <View className={pending(item.approval) ? 'my-3' : 'my-1.5'}>
          <Answer approval={item.approval} thread={thread} />
        </View>
      )
    case 'takeover':
      return <TakeoverCard takeover={item.takeover} agentName={agent.name} />
    case 'outcome':
      return <OutcomeMarker {...item.outcome} />
    case 'live':
      return <LiveTurnView item={item} thread={thread} SentAt={SentAt} />
  }
}

const pending = (a: Approval) => a.status === 'pending'

const Answer = ({ approval, thread }: { approval: Approval; thread: ThreadController }) => <ApprovalCard approval={approval} onResolve={(ok) => thread.resolveApproval(approval.id, ok)} />

function LiveTurnView({ item, thread, SentAt }: { item: Extract<TimelineItem, { kind: 'live' }>; thread: ThreadController; SentAt?: SentAt }) {
  const { approvals, outcome } = item
  // a turn the owner didn't start: what it writes is its own note (only send_to_user reaches them)
  const live = item.live.private ? { ...item.live, parts: asNotes(item.live.parts) } : item.live
  const running = live.status === 'running'
  // Split the live parts where messages arrived mid-run, so they show where the agent took them.
  const segments: { parts: typeof live.parts; after?: (typeof live.interjections)[number] }[] = []
  let from = 0
  for (const i of live.interjections) {
    segments.push({ parts: live.parts.slice(from, i.at), after: i })
    from = i.at
  }
  segments.push({ parts: live.parts.slice(from) })
  const last = segments.length - 1
  const tail = live.parts[live.parts.length - 1]
  const showWorking = running && (live.parts.length === 0 || (tail?.type === 'text' && !!thread.state.activity))

  return (
    <View className="gap-6">
      {segments.map(({ parts, after }, i) =>
        parts.length > 0 || after ? (
          <View key={i} className="gap-6">
            {parts.length > 0 ? <AssistantParts parts={parts} live={running && i === last} streaming={running && i === last} /> : null}
            {after ? (
              after.message.role === 'user' ? (
                <UserMessage message={after.message} reactions={thread.state.reactions[after.message.id]} SentAt={SentAt} />
              ) : (
                <AssistantParts parts={after.message.parts} source={after.message.source} />
              )
            ) : null}
          </View>
        ) : null,
      )}
      {approvals.length > 0 || outcome || showWorking ? (
        <View className="gap-3">
          {approvals.map((a) => (
            <Answer key={a.id} approval={a} thread={thread} />
          ))}
          {showWorking ? <WorkingIndicator activity={thread.state.activity} /> : null}
          {outcome && !running ? <OutcomeMarker {...outcome} /> : null}
        </View>
      ) : null}
    </View>
  )
}
