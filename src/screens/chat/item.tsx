import { memo } from 'react'
import type { Agent, Approval } from '@shared/types'
import type { PendingMessage } from '@client/chat'
import type { TimelineItem } from '@client/timeline'
import type { ThreadController } from '@client/use-thread'
import { View } from '@ui'
import { ApprovalCard } from './approval-card'
import { CallEntry } from './call-entry'
import { AssistantMessage, DayMarker, Foot, Hello, Note, OutcomeMarker, PendingBubble, UserMessage, WorkingIndicator, type MessageFrame } from './messages'
import { TakeoverCard } from './takeover-card'
import { ChatAgent, HelperRow } from './task-link'

interface ItemProps {
  item: TimelineItem
  thread: ThreadController
  agent: Agent
  Frame?: MessageFrame
  /** back to where it was written */
  onEdit?: (message: PendingMessage) => void
}

/** One thing in a chat, whatever list it is in, with the space before it. What can be done in the chat (`thread`) is the same as long as the chat is. */
export const ChatItem = memo(
  (props: ItemProps) => (
    <ChatAgent value={props.agent}>
      <View className={gap(props.item)}>
        <Item {...props} />
      </View>
    </ChatAgent>
  ),
  (a, b) => a.item === b.item && a.agent === b.agent && a.thread.id === b.thread.id,
)

/** a line belongs to what's above it */
function gap(item: TimelineItem): string {
  if ((item.kind === 'user' || item.kind === 'assistant' || item.kind === 'pending') && item.isClose) return 'pt-1'
  if (item.kind === 'helper' || item.kind === 'outcome' || (item.kind === 'approval' && item.approval.status !== 'pending')) return 'pt-3'
  return 'pt-6'
}

function Item({ item, thread, agent, Frame, onEdit }: ItemProps) {
  const card = (a: Approval) => <ApprovalCard key={a.id} approval={a} threadId={thread.id} onResolve={(ok, always) => thread.resolveApproval(a.id, ok, always)} />
  switch (item.kind) {
    case 'day':
      return <DayMarker label={item.label} />
    case 'user':
      return (
        <UserMessage
          message={item.message}
          reactions={item.reactions}
          showsTime={item.showsTime}
          showsSource={item.showsSource}
          isLast={item.isLast}
          seen={item.seen}
          goTo={thread.goTo}
          Frame={Frame}
        />
      )
    case 'assistant':
      return (
        <AssistantMessage
          message={item.message}
          parts={item.parts}
          part={item.part}
          reactions={item.reactions}
          live={item.live}
          typing={item.typing}
          showsTime={item.showsTime}
          showsSource={item.showsSource}
          isLast={item.isLast}
          failed={item.outcome?.status === 'error'}
          answers={item.approvals.length ? item.approvals.map(card) : null}
          outcome={item.outcome ? <OutcomeMarker {...item.outcome} /> : null}
          goTo={thread.goTo}
          onReact={thread.react}
          Frame={Frame}
        />
      )
    case 'note':
      return <Note message={item.message} isNow={item.isNow} />
    case 'call':
      return <CallEntry part={item.part} />
    case 'approval':
      return card(item.approval)
    case 'takeover':
      return <TakeoverCard takeover={item.takeover} agentName={agent.name} />
    case 'helper':
      return <HelperRow task={item.task} />
    case 'outcome':
      return <OutcomeMarker {...item.outcome} />
    case 'working':
      return (
        <>
          <WorkingIndicator activity={item.activity} />
          <Foot at={null} />
        </>
      )
    case 'hello':
      return <Hello />
    case 'pending':
      return (
        <PendingBubble
          p={item.pending}
          showsTime={item.showsTime}
          isLast={item.isLast}
          goTo={thread.goTo}
          onRetry={() => thread.retry(item.pending.id)}
          onEdit={
            onEdit &&
            (() => {
              thread.discard(item.pending.id)
              onEdit(item.pending)
            })
          }
          onDiscard={() => thread.discard(item.pending.id)}
        />
      )
  }
}
