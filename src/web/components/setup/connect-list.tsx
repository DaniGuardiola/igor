// A list of things to connect, each through what or as whom. What connecting one takes is on its own screen (connect-screen.tsx).
import { Check, ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ConnectorInfo } from '@shared/types'
import { ConnectorIcon } from '@web/components/icons'
import { Button } from '@web/components/ui/button'

export const ConnectList = ({ children }: { children: ReactNode }) => <ul className="divide-y overflow-hidden rounded-3xl border bg-card shadow-soft">{children}</ul>

interface RowProps {
  icon: string | null
  name: string
  line: ReactNode
  /** connected, and working */
  ready: boolean
  /** what's there to press when it isn't */
  action?: string
  onOpen?: () => void
}

/** The whole row opens it: its button says what for. */
export function ConnectRow({ icon, name, line, ready, action, onOpen }: RowProps) {
  return (
    <li className="relative flex min-h-16 items-center gap-3.5 py-2.5 pr-3 pl-4 transition-colors has-[button:hover]:bg-accent/50">
      <ConnectorIcon name={icon} className="size-5 shrink-0 text-foreground/75" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium">{name}</span>
        <span className="block truncate text-[13px] text-muted-foreground">{line}</span>
      </span>
      {ready ? <Check className="size-[18px] shrink-0 text-success" strokeWidth={2.5} aria-label="Connected" /> : null}
      {!onOpen ? (
        <span className="w-1" />
      ) : action ? (
        <Button variant="outline" size="sm" aria-label={`${action} ${name}`} className="static after:absolute after:inset-0" onClick={onOpen}>
          {action}
        </Button>
      ) : (
        <button
          type="button"
          aria-label={name}
          onClick={onOpen}
          className="rounded-full p-1 text-subtle-foreground outline-none after:absolute after:inset-0 focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          <ChevronRight className="size-4" />
        </button>
      )}
    </li>
  )
}

/** "sam@proton.me · 3 calendars", or through what it would be */
export function linkLine(c: ConnectorInfo): string {
  if (c.state === 'disabled') return `Through ${c.link?.via}`
  if (c.state !== 'ready' && c.stateDetail) return c.stateDetail
  return [c.link?.account, c.link?.extra].filter(Boolean).join(' · ') || 'Connected'
}

/** what there is to press: to connect it, or to put one right that doesn't work (or soon won't) */
export const fixLabel = (c: ConnectorInfo) => (c.state === 'disabled' ? 'Connect' : c.link?.fix?.label)
