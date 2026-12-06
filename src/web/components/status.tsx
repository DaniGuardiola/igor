import { Sparkles } from 'lucide-react'
import type { BrainId, BrainStatus, ConnectorInfo } from '@shared/types'
import { cn } from '@web/lib/utils'

export function brainState(b: BrainStatus): { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' } {
  switch (b.state) {
    case 'ready':
      return { label: 'Ready', tone: 'success' }
    case 'signed_out':
      return { label: 'Signed out', tone: 'warning' }
    case 'waiting':
      return { label: 'Waiting for the computer', tone: 'neutral' }
    case 'rate_limited':
      return { label: 'Resting', tone: 'warning' }
    default:
      return { label: 'Not available', tone: 'danger' }
  }
}

export function BrainMark({ id, className }: { id: BrainId; className?: string }) {
  return (
    <span
      className={cn(
        'flex size-10 shrink-0 items-center justify-center rounded-xl',
        id === 'claude'
          ? 'bg-[oklch(0.93_0.04_45)] text-[oklch(0.55_0.14_40)] dark:bg-[oklch(0.32_0.06_45)] dark:text-[oklch(0.82_0.1_45)]'
          : 'bg-[oklch(0.93_0.02_170)] text-[oklch(0.45_0.08_170)] dark:bg-[oklch(0.3_0.04_170)] dark:text-[oklch(0.82_0.07_170)]',
        className,
      )}
    >
      {id === 'claude' ? (
        <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden="true">
          <path d="M12 2.5l1.6 6.1 5.6-3-3 5.6 6.1 1.6-6.1 1.6 3 5.6-5.6-3L12 21.5l-1.6-6.1-5.6 3 3-5.6L1.7 11.2l6.1-1.6-3-5.6 5.6 3z" />
        </svg>
      ) : (
        <Sparkles className="size-5" strokeWidth={1.75} />
      )}
    </span>
  )
}

export function connectorTone(c: ConnectorInfo) {
  switch (c.state) {
    case 'ready':
      return { label: 'Ready', tone: 'success' as const }
    case 'starting':
      return { label: c.install?.state === 'installing' ? 'Setting up' : 'Starting', tone: 'brand' as const }
    case 'needs_setup':
      return { label: 'Needs setup', tone: 'warning' as const }
    case 'error':
      return { label: 'Not working', tone: 'danger' as const }
    default:
      return c.found ? { label: 'Found', tone: 'brand' as const } : { label: 'Off', tone: 'neutral' as const }
  }
}
