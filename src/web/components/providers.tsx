// Settings → Providers: whose models the assistants think with, and on whose account.
import { useState } from 'react'
import type { BrainId, BrainStatus } from '@shared/types'
import { accountLine, ConnectProvider, isConnected, stopSignIn } from '@web/components/setup/connect-provider'
import { BrainMark, brainState } from '@web/components/status'
import { Button } from '@web/components/ui/button'
import { Dialog } from '@web/components/ui/dialog'
import { Section, Skeleton } from '@web/components/ui/misc'
import { Pill } from '@web/components/ui/pill'
import { humanError } from '@web/lib/api'
import { useBrains } from '@web/lib/queries'

/** a sign-in that ends by itself is worth saying this long before */
const SOON = 10 * 86_400_000

/** "3 January", when the sign-in ends soon */
const endsSoon = (b: BrainStatus) => {
  const at = b.account?.endsAt ? Date.parse(b.account.endsAt) : NaN
  return at - Date.now() < SOON ? new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) : null
}

export function ProvidersSection() {
  const brains = useBrains()
  const [open, setOpen] = useState<{ id: BrainId; again: boolean } | null>(null)
  const brain = brains.data?.find((b) => b.id === open?.id)
  const close = () => {
    if (open) stopSignIn(open.id)
    setOpen(null)
  }
  return (
    <Section id="brains" title="Providers" description="What your assistants think with. Each assistant uses one.">
      {brains.isLoading ? (
        <Skeleton className="h-36 rounded-2xl" />
      ) : brains.error ? (
        <p className="text-[14px] text-muted-foreground">{humanError(brains.error)}</p>
      ) : (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-soft">
          {brains.data?.map((b) => {
            const ends = endsSoon(b)
            const st = brainState(b)
            return (
              <li key={b.id} className="flex items-center gap-3 px-4 py-3.5">
                <BrainMark id={b.id} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[15px] font-medium">{b.name}</span>
                    {isConnected(b) && b.state !== 'ready' && b.state !== 'waiting' ? (
                      <Pill tone={st.tone} dot>
                        {st.label}
                      </Pill>
                    ) : null}
                  </div>
                  <p className="truncate text-[13px] text-muted-foreground">{accountLine(b) ?? (b.state === 'signed_out' ? 'Not connected' : (b.detail ?? st.label))}</p>
                  {ends ? (
                    <p className="text-[13px] text-warning-foreground">Sign in again by {ends}</p>
                  ) : isConnected(b) && b.state !== 'ready' && b.state !== 'waiting' && b.detail ? (
                    <p className="text-[13px] text-muted-foreground">{b.detail}</p>
                  ) : null}
                </div>
                <Button
                  variant={isConnected(b) && !ends ? 'quiet' : 'outline'}
                  size="sm"
                  aria-label={`${isConnected(b) ? 'Change' : 'Connect'} ${b.name}`}
                  onClick={() => setOpen({ id: b.id, again: !!ends })}
                >
                  {!isConnected(b) ? 'Connect' : ends ? 'Sign in' : 'Change'}
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      {open && brain ? (
        <Dialog open filled hideTitle title={brain.name} onOpenChange={(o) => !o && close()}>
          <div className="pt-8 pb-4">
            <ConnectProvider brain={brain} again={open.again} onDone={close} />
          </div>
        </Dialog>
      ) : null}
    </Section>
  )
}
