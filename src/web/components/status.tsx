import type { BrainId } from '@shared/types'
import { cn } from '@client/format'
import { LOGOS } from '@screens/logos'

export const BrainLogo = ({ id, className }: { id: BrainId; className?: string }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={cn(LOGOS[id].className, className)} aria-hidden="true">
    <path d={LOGOS[id].path} />
  </svg>
)
