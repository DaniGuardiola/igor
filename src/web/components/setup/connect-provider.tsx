// From a picked provider to one that answers: its computer, if that isn't up yet, then signing in.
import { useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useEffectEvent, useState } from 'react'
import type { BrainStatus } from '@shared/types'
import { ChatGptSignIn } from '@web/components/chatgpt-sign-in'
import { ClaudeSignIn } from '@web/components/claude-sign-in'
import { ComputerSetupCard, useComputerSetup } from '@web/components/computer/computer-setup'
import { BrainLogo } from '@web/components/status'
import { Button } from '@web/components/ui/button'
import { Spinner } from '@web/components/ui/spinner'
import { keys } from '@web/lib/queries'
import { StepTitle } from './step-frame'

export const isConnected = (b: BrainStatus) => b.state === 'ready' || b.state === 'rate_limited'

/** long enough to see that it worked */
const SEEN = 1100

export function ConnectProvider({ brain, onConnected }: { brain: BrainStatus; onConnected: () => void }) {
  const qc = useQueryClient()
  const computer = useComputerSetup()
  const connected = isConnected(brain)
  const next = useEffectEvent(onConnected)
  useEffect(() => {
    if (!connected) return
    const t = setTimeout(() => next(), SEEN)
    return () => clearTimeout(t)
  }, [connected])

  // the computer is up, so whether it's signed in is known any moment (an event says so; this covers a missed one)
  const settling = brain.state === 'waiting' && computer?.state === 'running'
  useEffect(() => {
    if (!settling) return
    const t = setInterval(() => void qc.invalidateQueries({ queryKey: keys.brains }), 2_500)
    return () => clearInterval(t)
  }, [settling, qc])

  const onComputer = brain.state === 'waiting' && !settling
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={onComputer ? 'computer' : 'provider'}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -6 }}
        transition={{ duration: 0.3, ease: [0.32, 0.72, 0, 1] }}
      >
        {onComputer ? (
          computer ? (
            <ComputerSetupCard status={computer} page />
          ) : (
            <Spinner className="mx-auto size-6" />
          )
        ) : (
          <>
            <div className="relative mx-auto mb-6 size-16">
              <BrainLogo id={brain.id} className={`provider-${brain.id} size-16`} />
              {connected ? (
                <motion.span
                  initial={{ scale: 0 }}
                  animate={{ scale: 1 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 22 }}
                  className="absolute -right-2 -bottom-2 flex size-7 items-center justify-center rounded-full bg-success text-background ring-4 ring-background"
                >
                  <Check className="size-4" strokeWidth={3} />
                </motion.span>
              ) : null}
            </div>
            <div aria-live="polite">
              <StepTitle>{connected ? `${brain.name} is connected` : `Connect ${brain.name}`}</StepTitle>
            </div>
            <div className="mt-8 flex min-h-[7.5rem] justify-center">
              {connected ? null : brain.state === 'signed_out' ? (
                brain.id === 'chatgpt' ? (
                  <ChatGptSignIn brain={brain} primary auto />
                ) : (
                  <ClaudeSignIn brain={brain} primary auto />
                )
              ) : brain.state === 'waiting' ? (
                <Spinner className="size-6" />
              ) : (
                <Unavailable brain={brain} />
              )}
            </div>
          </>
        )}
      </motion.div>
    </AnimatePresence>
  )
}

function Unavailable({ brain }: { brain: BrainStatus }) {
  const qc = useQueryClient()
  const [trying, setTrying] = useState(false)
  return (
    <div className="flex max-w-sm flex-col items-center gap-5 text-center">
      <p className="text-[14.5px] leading-relaxed break-words text-muted-foreground">{brain.detail ?? `${brain.name} doesn’t answer.`}</p>
      <Button
        loading={trying}
        onClick={async () => {
          setTrying(true)
          await qc.refetchQueries({ queryKey: keys.brains })
          setTrying(false)
        }}
      >
        Try again
      </Button>
    </div>
  )
}
