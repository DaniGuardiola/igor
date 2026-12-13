// The providers, one tile each. Those that are connected say as whom.
import { Check } from 'lucide-react'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import type { BrainId, BrainStatus } from '@shared/types'
import { BrainLogo } from '@web/components/status'
import { cn } from '@client/format'
import { StepTitle } from './step-frame'

interface PickProviderProps {
  /** who'll think with it */
  name: string
  brains: BrainStatus[]
  /** the one the assistant will think with, when there's more than one it could be */
  used?: BrainId
  /** to connect it, or to see as whom it is */
  onOpen: (brain: BrainId) => void
  onUse?: (brain: BrainId) => void
}

export function PickProvider({ name, brains, used, onOpen, onUse }: PickProviderProps) {
  // only the one that goes to the next screen is named for the transition (styles.css)
  const [leaving, setLeaving] = useState<BrainId | null>(null)
  const pick = (b: BrainStatus) => {
    if (used && b.account && b.id !== used) return onUse?.(b.id)
    flushSync(() => setLeaving(b.id))
    onOpen(b.id)
  }
  return (
    <>
      <StepTitle>What should {name} think with?</StepTitle>
      <div className="mt-7 grid grid-cols-2 gap-3 sm:mt-8 sm:gap-4">
        {brains.map((b) => (
          <button
            key={b.id}
            type="button"
            aria-pressed={used && b.account ? b.id === used : undefined}
            onClick={() => pick(b)}
            className={cn(
              'relative flex min-w-0 flex-col items-center rounded-3xl border bg-card px-3 pt-9 pb-6 shadow-soft transition-all outline-none hover:-translate-y-0.5 hover:border-border-strong hover:shadow-float focus-visible:ring-[3px] focus-visible:ring-ring active:translate-y-0 active:scale-[0.98]',
              b.id === used && 'border-brand ring-1 ring-brand hover:border-brand',
            )}
          >
            <span className="flex size-12 items-center justify-center">
              <BrainLogo id={b.id} className={cn('size-12', leaving === b.id && `provider-${b.id}`)} />
            </span>
            <span className="mt-4 text-[17px] font-semibold">{b.name}</span>
            <span className="mt-0.5 flex h-5 max-w-full items-center gap-1 text-[13px] text-muted-foreground">
              {b.account ? (
                <>
                  <Check className="size-3.5 shrink-0 text-success" strokeWidth={3} aria-label="Connected as" />
                  <span className="truncate">{b.account.label}</span>
                </>
              ) : null}
            </span>
          </button>
        ))}
      </div>
    </>
  )
}
