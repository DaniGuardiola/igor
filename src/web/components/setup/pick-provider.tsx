// The providers, one tile each. Those that are connected say as whom.
import { Check } from 'lucide-react'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import type { BrainId, BrainStatus } from '@shared/types'
import { BrainLogo } from '@web/components/status'
import { Spinner } from '@web/components/ui/spinner'
import { cn } from '@web/lib/utils'
import { StepTitle } from './step-frame'

/** `busy`: the one whose click is still being worked on */
export function PickProvider({ title, brains, busy, onPick }: { title: string; brains: BrainStatus[]; busy?: BrainId | null; onPick: (brain: BrainStatus) => void }) {
  // only the one that goes to the next screen is named for the transition (styles.css)
  const [leaving, setLeaving] = useState<BrainId | null>(null)
  const pick = (b: BrainStatus) => {
    if (busy) return
    flushSync(() => setLeaving(b.id))
    onPick(b)
  }
  return (
    <>
      <StepTitle>{title}</StepTitle>
      <div className="mt-7 grid grid-cols-2 gap-3 sm:mt-8 sm:gap-4">
        {brains.map((b) => (
          <button
            key={b.id}
            type="button"
            aria-busy={busy === b.id}
            onClick={() => pick(b)}
            className={cn(
              'relative flex min-w-0 flex-col items-center rounded-3xl border bg-card px-3 pt-9 pb-6 shadow-soft transition-all outline-none hover:-translate-y-0.5 hover:border-border-strong hover:shadow-float focus-visible:ring-[3px] focus-visible:ring-ring active:translate-y-0 active:scale-[0.98]',
              busy && busy !== b.id && 'opacity-50',
            )}
          >
            <span className="flex size-12 items-center justify-center">
              {busy === b.id ? <Spinner className="size-6" /> : <BrainLogo id={b.id} className={cn('size-12', leaving === b.id && `provider-${b.id}`)} />}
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
