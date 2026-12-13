import type { BrainId, ConnectorInfo } from '@shared/types'
import { cn } from '@client/format'
import { LOGOS } from '@screens/logos'

export const BrainLogo = ({ id, className }: { id: BrainId; className?: string }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={cn(LOGOS[id].className, className)} aria-hidden="true">
    <path d={LOGOS[id].path} />
  </svg>
)

export function connectorTone(c: ConnectorInfo) {
  switch (c.state) {
    case 'ready':
      return { label: c.link ? 'Connected' : 'Ready', tone: 'success' as const }
    case 'starting':
      return { label: 'Starting', tone: 'brand' as const }
    case 'needs_setup':
      return { label: c.link ? 'Signed out' : 'Needs setup', tone: 'warning' as const }
    case 'error':
      return { label: 'Not working', tone: 'danger' as const }
    default:
      return { label: c.link ? 'Not connected' : 'Off', tone: 'neutral' as const }
  }
}
