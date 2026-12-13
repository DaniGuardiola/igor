// A card the assistant put in its reply (show_action): a title, a short note and one button that
// takes you somewhere in the app. Cards only navigate (or open a dialog); they never change anything.
import type { ReactNode } from 'react'
import { actionPath, type ActionKind, type ActionPart } from '@shared/types'
import { usePlugins } from '@client/plugins'
import { useBrains, useConnectors } from '@client/queries'
import { Appear, Icon, Link, Text, View, type IconType } from '@ui'
import { AlertCircle, ArrowRight, Brain, Hand, MessageSquare, Monitor, Plug, Plus, Settings, SlidersHorizontal } from '@ui/icons'
import { ConnectorIcon } from '../icons'
import { Done, Line, Quiet } from './line'
import { useChatAgent } from './task-link'

const BUTTON: Record<ActionKind, string> = {
  open_connector: 'Set up',
  add_connector: 'Add a plugin',
  connect_matrix: 'Set up Matrix',
  sign_in_brain: 'Sign in',
  open_settings: 'Open Settings',
  open_assistant_settings: 'Open settings',
  open_computer: 'Open the computer',
  take_over: 'Take over',
}

const ICON: Record<ActionKind, IconType> = {
  open_connector: Plug,
  add_connector: Plus,
  connect_matrix: MessageSquare,
  sign_in_brain: Brain,
  open_settings: Settings,
  open_assistant_settings: SlidersHorizontal,
  open_computer: Monitor,
  take_over: Hand,
}

/** where the card leads, and what is so now, when it's done already */
function useAction(part: ActionPart) {
  const href = actionPath(part, useChatAgent().slug)
  const is = (p: { id: string }) => part.action === 'open_connector' && p.id === part.target
  const connector = useConnectors().data?.find(is)
  const plugin = usePlugins().data?.find(is)
  const brain = useBrains().data?.find((b) => part.action === 'sign_in_brain' && b.id === part.target)
  const done = connector?.state === 'ready' ? `${connector.name} is connected` : brain?.state === 'ready' ? `${brain.name} is signed in` : null
  return { href, logo: (connector ?? plugin)?.icon, done }
}

function Go({ part, href }: { part: ActionPart; href: string }) {
  const label = BUTTON[part.action]
  return (
    <Link
      href={href}
      label={`${label}: ${part.title}`}
      className="ml-12 h-8 flex-row items-center gap-1.5 self-start rounded-full bg-secondary px-3.5 transition-colors hover:bg-accent sm:ml-0 sm:self-center"
    >
      <Text className="text-[13px] font-medium whitespace-nowrap text-secondary-foreground">{label}</Text>
      <Icon of={ArrowRight} className="size-3.5 text-secondary-foreground" strokeWidth={2} />
    </Link>
  )
}

const CARD = 'w-full max-w-md gap-2.5 rounded-2xl border bg-card p-3 shadow-soft sm:flex-row sm:items-center sm:gap-3'

export function ActionCard({ part }: { part: ActionPart }) {
  const { href, logo, done } = useAction(part)
  // one that's open has its card at the end of the chat (timeline.ts)
  if (part.action === 'take_over') return <Line icon={<Quiet of={Hand} />}>{['Asked for your hands', part.note].filter(Boolean).join(' · ')}</Line>
  if (done)
    return (
      <Link href={href} className="max-w-full self-start">
        <Line icon={<Done />}>{done}</Line>
      </Link>
    )
  const icon = 'size-[18px] text-foreground/80'
  return (
    <Appear className={`${CARD} border-border`}>
      <View className="min-w-0 flex-row items-center gap-3 sm:flex-1">
        <View className="size-9 shrink-0 items-center justify-center rounded-xl bg-muted">
          {logo ? <ConnectorIcon name={logo} className={icon} /> : <Icon of={ICON[part.action]} className={icon} />}
        </View>
        <View className="min-w-0 flex-1">
          <Text className="text-[14.5px] leading-snug font-medium">{part.title}</Text>
          {part.note ? <Text className="mt-0.5 text-[13px] leading-snug text-muted-foreground">{part.note}</Text> : null}
        </View>
      </View>
      <Go part={part} href={href} />
    </Appear>
  )
}

/** Something went wrong, and what puts it right. */
export function ProblemCard({ text, action }: { text: string; action?: ActionPart }) {
  return action ? <Fixable text={text} action={action} /> : <Problem text={text} />
}

function Fixable({ text, action }: { text: string; action: ActionPart }) {
  const { href, done } = useAction(action)
  return done ? <Solved text={`${text.replace(/\.$/, '')} · ${done} again`} href={href} /> : <Problem text={text} button={<Go part={action} href={href} />} />
}

/** It did go wrong, and wouldn't now. */
const Solved = ({ text, href }: { text: string; href: string }) => (
  <Link href={href} className="max-w-full flex-row items-start gap-2 self-start">
    <View className="h-5 w-4 shrink-0 items-center justify-center">
      <Quiet of={AlertCircle} />
    </View>
    <Text className="min-w-0 shrink text-[14px] leading-5 text-muted-foreground">{text}</Text>
  </Link>
)

const Problem = ({ text, button }: { text: string; button?: ReactNode }) => (
  <Appear className={`${CARD} border-warning/35`}>
    <View className="min-w-0 flex-row items-center gap-3 sm:flex-1">
      <View className="size-9 shrink-0 items-center justify-center rounded-xl bg-warning-soft">
        <Icon of={AlertCircle} className="size-[18px] text-warning-foreground" />
      </View>
      <Text className="min-w-0 flex-1 text-[14.5px] leading-snug">{text}</Text>
    </View>
    {button}
  </Appear>
)
