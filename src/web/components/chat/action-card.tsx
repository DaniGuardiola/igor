// A card the assistant put in its reply (show_action): a title, a short note and one button that
// takes you somewhere in the app. Cards only navigate (or open a dialog); they never change anything.
import { useNavigate } from '@tanstack/react-router'
import { ArrowRight, Brain, MessageSquare, Monitor, Plug, Plus, Settings, SlidersHorizontal } from 'lucide-react'
import { motion } from 'motion/react'
import { createContext, useContext, type ReactNode } from 'react'
import { actionPath, type ActionKind, type ActionPart } from '@shared/types'
import { ConnectorIcon } from '@web/components/icons'
import { useConnectors } from '@web/lib/queries'

/** What pressing a card does. ThreadView provides navigation; the setup page overrides some actions. */
export type ActionHandler = (part: ActionPart) => void
const ActionContext = createContext<ActionHandler | null>(null)

export function ActionProvider({ onAction, children }: { onAction: ActionHandler; children: ReactNode }) {
  return <ActionContext.Provider value={onAction}>{children}</ActionContext.Provider>
}

/** Default handler: go to the card's page inside the app. */
export function useNavigateAction(agentSlug: string): ActionHandler {
  const navigate = useNavigate()
  return (part) => void navigate({ href: actionPath(part, agentSlug) })
}

const BUTTON: Record<ActionKind, string> = {
  open_connector: 'Open',
  add_connector: 'Add a connector',
  connect_matrix: 'Set up Matrix',
  sign_in_brain: 'Sign in',
  open_settings: 'Open Settings',
  open_assistant_settings: 'Open settings',
  open_computer: 'Open the computer',
}

function KindIcon({ part }: { part: ActionPart }) {
  const connectors = useConnectors()
  const cls = 'size-[18px]'
  switch (part.action) {
    case 'open_connector': {
      const c = connectors.data?.find((x) => x.id === part.target)
      return c ? <ConnectorIcon name={c.icon} className={cls} /> : <Plug className={cls} strokeWidth={1.75} />
    }
    case 'add_connector':
      return <Plus className={cls} strokeWidth={1.75} />
    case 'connect_matrix':
      return <MessageSquare className={cls} strokeWidth={1.75} />
    case 'sign_in_brain':
      return <Brain className={cls} strokeWidth={1.75} />
    case 'open_settings':
      return <Settings className={cls} strokeWidth={1.75} />
    case 'open_assistant_settings':
      return <SlidersHorizontal className={cls} strokeWidth={1.75} />
    case 'open_computer':
      return <Monitor className={cls} strokeWidth={1.75} />
  }
}

export function ActionCard({ part }: { part: ActionPart }) {
  const onAction = useContext(ActionContext)
  const connectors = useConnectors()
  const connector = part.action === 'open_connector' ? connectors.data?.find((c) => c.id === part.target) : undefined
  const label = part.action === 'open_connector' ? (connector && connector.state !== 'ready' ? 'Set up' : 'Open') : BUTTON[part.action]
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className="@container my-1 max-w-md rounded-2xl border bg-card p-3 shadow-soft"
    >
      <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2.5 @min-[24rem]:grid-cols-[auto_1fr_auto]">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-foreground/80">
          <KindIcon part={part} />
        </span>
        <span className="min-w-0">
          <span className="block text-[14.5px] leading-snug font-medium">{part.title}</span>
          {part.note ? <span className="mt-0.5 block text-[13px] leading-snug text-muted-foreground">{part.note}</span> : null}
        </span>
        <button
          type="button"
          disabled={!onAction}
          onClick={() => onAction?.(part)}
          aria-label={`${label}: ${part.title}`}
          className="col-start-2 inline-flex h-8 items-center gap-1.5 justify-self-start rounded-full bg-secondary px-3.5 text-[13px] font-medium whitespace-nowrap text-secondary-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-50 @min-[24rem]:col-start-3 @min-[24rem]:justify-self-end [&_svg]:size-3.5"
        >
          {label}
          <ArrowRight />
        </button>
      </div>
    </motion.div>
  )
}
