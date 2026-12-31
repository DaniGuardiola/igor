import { useState } from 'react'
import type { Approval } from '@shared/types'
import { cn } from '@client/format'
import { EFFECT } from '@client/plugins'
import { useNow } from '@client/use-now'
import { Appear, Button, Icon, Link, Press, Scroll, Text, View } from '@ui'
import { Check, ChevronDown, ShieldQuestion, X } from '@ui/icons'
import { Done, Line } from './line'
import { taskPath, useChatAgent, useTaskTitle } from './task-link'

const VIA: Record<string, string> = { matrix: 'on Matrix' }

/** how long igor waits for an answer (server/tools/approvals.ts), in minutes */
const WAITS = 30

interface ApprovalCardProps {
  approval: Approval
  /** the chat it's shown in: a background task's names the task */
  threadId: string
  onResolve: (approved: boolean, always?: boolean) => Promise<void>
}

/** "… before sending an email" */
const before = ({ words, title }: Approval) => `before ${words ? words.doing.charAt(0).toLowerCase() + words.doing.slice(1) : title}`

/** Inline "may I?" card. Resolved approvals shrink to one quiet line. */
export function ApprovalCard(props: ApprovalCardProps) {
  return props.approval.status === 'pending' ? <Question {...props} /> : <Answered {...props} />
}

function Answered({ approval }: ApprovalCardProps) {
  const { always, words } = approval
  const ok = approval.status === 'approved'
  const line = (
    <Line
      icon={
        ok ? (
          <Done />
        ) : (
          <View className="size-4 items-center justify-center rounded-full bg-muted">
            <Icon of={X} className="size-2.5 text-subtle-foreground" strokeWidth={3} />
          </View>
        )
      }
    >
      {approval.status === 'expired' ? 'No answer, so they didn’t' : always ? `Never asks ${before(approval)}` : ok ? 'You said yes' : 'You said no'}
      <Text className="text-subtle-foreground">
        {' · '}
        {[approval.title, approval.resolvedVia && VIA[approval.resolvedVia]].filter(Boolean).join(' · ')}
      </Text>
    </Line>
  )
  // where that's undone
  return always && words ? (
    <Link href={`/plugins/${encodeURIComponent(words.from)}`} className="max-w-full self-start">
      {line}
    </Link>
  ) : (
    line
  )
}

function Question({ approval, threadId, onResolve }: ApprovalCardProps) {
  const [busy, setBusy] = useState<'yes' | 'always' | 'no' | null>(null)
  const [open, setOpen] = useState(approval.effect === 'external' || approval.effect === 'money')
  const left = Math.ceil(WAITS - (useNow() - Date.parse(approval.createdAt)) / 60_000)

  const answer = (how: 'yes' | 'always' | 'no') => async () => {
    setBusy(how)
    try {
      await onResolve(how !== 'no', how === 'always')
    } finally {
      setBusy(null)
    }
  }

  return (
    <Appear role="group" label="Needs your OK" className="overflow-hidden rounded-2xl border border-warning/35 bg-card shadow-float">
      <View className="flex-row items-start gap-3 px-4 pt-3.5">
        <View className="mt-0.5 size-8 shrink-0 items-center justify-center rounded-full bg-warning-soft">
          <Icon of={ShieldQuestion} className="size-4 text-warning-foreground" />
        </View>
        <View className="min-w-0 flex-1">
          <Text className="text-[12.5px] font-medium text-warning-foreground">Needs your OK · {EFFECT[approval.effect]}</Text>
          <Text className="mt-0.5 text-[15px] leading-snug font-medium wrap-anywhere">{approval.title}</Text>
          {approval.threadId !== threadId ? <FromTask id={approval.threadId} /> : null}
        </View>
      </View>
      {approval.detail ? (
        <View className="pt-2 pr-4 pl-4 sm:pl-15">
          <Press onPress={() => setOpen((o) => !o)} expanded={open} className="group min-h-11 flex-row items-center gap-1 rounded-xl bg-muted/60 px-3">
            <Text className="text-[12.5px] text-muted-foreground group-hover:text-foreground">{open ? 'Hide details' : 'Show details'}</Text>
            <View className={cn('transition-transform', open && 'rotate-180')}>
              <Icon of={ChevronDown} className="size-3.5 text-muted-foreground group-hover:text-foreground" strokeWidth={2} />
            </View>
          </Press>
          {open ? (
            <Scroll className="mt-2 max-h-72 rounded-xl bg-muted/80 p-3">
              <Text className="text-[13.5px] leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground/85">{approval.detail}</Text>
            </Scroll>
          ) : null}
        </View>
      ) : null}
      <View className="mt-3 gap-x-2 gap-y-1 border-t border-border/70 bg-muted/30 px-3 py-2.5 sm:flex-row-reverse sm:items-center">
        <View className="flex-row items-center justify-end gap-2">
          {left < 10 ? <Text className="min-w-0 flex-1 truncate pl-1 text-[12.5px] text-muted-foreground tabular-nums">{`${Math.max(1, left)} min left`}</Text> : null}
          <Button variant="ghost" size="sm" onPress={answer('no')} loading={busy === 'no'} disabled={!!busy}>
            Don’t
          </Button>
          <Button size="sm" icon={Check} onPress={answer('yes')} loading={busy === 'yes'} disabled={!!busy}>
            Yes
          </Button>
        </View>
        {approval.canAlways ? (
          <View className="min-w-0 flex-row sm:mr-auto">
            <Press className="min-h-11 max-w-full justify-center rounded-xl px-2" onPress={answer('always')} disabled={!!busy}>
              <Text className="wrap-anywhere text-[13px] text-muted-foreground">{`Never ask ${before(approval)}`}</Text>
            </Press>
          </View>
        ) : null}
      </View>
    </Appear>
  )
}

const FromTask = ({ id }: { id: string }) => (
  <Link href={taskPath(useChatAgent(), id)} className="mt-0.5 max-w-full self-start">
    <Text className="wrap-anywhere text-[13px] text-muted-foreground underline underline-offset-2 hover:text-foreground">{useTaskTitle(id) ?? 'In the background'}</Text>
  </Link>
)
