// A card the assistant put in its reply (show_action): a title, a short note and one button that
// takes you somewhere in the app. Cards only navigate (or open a dialog); they never change anything.
import { createContext, useContext } from 'react'
import { actionPath, type ActionKind, type ActionPart } from '@shared/types'
import { useConnectors } from '@client/queries'
import { Appear, Icon, Link, Text, View, type IconType } from '@ui'
import { ArrowRight, Brain, Hand, MessageSquare, Monitor, Plug, Plus, Settings, SlidersHorizontal } from '@ui/icons'
import { ConnectorIcon } from '../icons'

/** Whose card it is: its settings are one of the places a card can open. */
export const AgentSlug = createContext('')

const BUTTON: Record<ActionKind, string> = {
  open_connector: 'Open',
  add_connector: 'Add a connector',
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

export function ActionCard({ part }: { part: ActionPart }) {
  const slug = useContext(AgentSlug)
  const connectors = useConnectors()
  const connector = part.action === 'open_connector' ? connectors.data?.find((c) => c.id === part.target) : undefined
  const label = part.action === 'open_connector' ? (connector && connector.state !== 'ready' ? 'Set up' : 'Open') : BUTTON[part.action]
  const icon = 'size-[18px] text-foreground/80'
  return (
    <Appear className="w-full max-w-md gap-2.5 rounded-2xl border border-border bg-card p-3 shadow-soft sm:flex-row sm:items-center sm:gap-3">
      <View className="min-w-0 flex-row items-center gap-3 sm:flex-1">
        <View className="size-9 shrink-0 items-center justify-center rounded-xl bg-muted">
          {connector ? <ConnectorIcon name={connector.icon} className={icon} /> : <Icon of={ICON[part.action]} className={icon} />}
        </View>
        <View className="min-w-0 flex-1">
          <Text className="text-[14.5px] leading-snug font-medium">{part.title}</Text>
          {part.note ? <Text className="mt-0.5 text-[13px] leading-snug text-muted-foreground">{part.note}</Text> : null}
        </View>
      </View>
      <Link
        href={actionPath(part, slug)}
        label={`${label}: ${part.title}`}
        className="ml-12 h-8 flex-row items-center gap-1.5 self-start rounded-full bg-secondary px-3.5 transition-colors hover:bg-accent sm:ml-0 sm:self-center"
      >
        <Text className="text-[13px] font-medium whitespace-nowrap text-secondary-foreground">{label}</Text>
        <Icon of={ArrowRight} className="size-3.5 text-secondary-foreground" strokeWidth={2} />
      </Link>
    </Appear>
  )
}
