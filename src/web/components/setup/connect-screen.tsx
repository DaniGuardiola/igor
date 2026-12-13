// The screen of one thing being connected: what it is, the step it's at, and at the end as whom. A page of its own in the
// first run, a dialog anywhere else.
import { useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { LayoutGroup, motion } from 'motion/react'
import { useEffect, useEffectEvent, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { ConnectorInfo, MatrixAccount } from '@shared/types'
import { ConnectorIcon } from '@screens/icons'
import { Button, type ButtonProps } from '@web/components/ui/button'
import { Dialog } from '@web/components/ui/dialog'
import { Spinner } from '@web/components/ui/spinner'
import { api, humanError } from '@client/api'
import { useConnectApp, useConnectMatrix, type Connecting } from '@client/connecting'
import { storeConnector } from '@client/queries'
import { Fading, FlowView, useKept, useShownStep } from './flow-view'
import { StepTitle } from './step-frame'

/** long enough to see that it worked, and as whom */
const SEEN = 1500

/** Its picture, with a check once it's connected. */
export const Emblem = ({ connected, children }: { connected: boolean; children: ReactNode }) => (
  // a longer step moves it up, and it slides there
  <motion.div layout="position" className="relative mx-auto mb-6 w-fit">
    {children}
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
  </motion.div>
)

export const IconTile = ({ name }: { name: string | null }) => (
  <span className="flex size-16 items-center justify-center rounded-[20px] border bg-card shadow-soft">
    <ConnectorIcon name={name} className="size-7 text-foreground/80" />
  </span>
)

interface ConnectedProps {
  name: string
  account: string | null
  extra?: string | null
  /** why it doesn't work right now */
  trouble?: string | null
  /** it goes on by itself */
  onSeen?: () => void
  children?: ReactNode
}

/** "Proton Drive is connected", and as whom */
export function Connected({ name, account, extra, trouble, onSeen, children }: ConnectedProps) {
  const seen = useEffectEvent(() => onSeen?.())
  const leaves = !!onSeen
  useEffect(() => {
    if (!leaves) return
    const t = setTimeout(() => seen(), SEEN)
    return () => clearTimeout(t)
  }, [leaves])
  return (
    <div className="text-center">
      <div aria-live="polite">
        <StepTitle>{trouble ? `${name} isn’t working` : `${name} is connected`}</StepTitle>
        {account ? <p className="mt-3 text-[16px] break-words">{account}</p> : null}
        {trouble || extra ? <p className="mt-1 text-[14.5px] text-pretty text-muted-foreground">{trouble ?? extra}</p> : null}
      </div>
      <div className="mx-auto mt-8 flex min-h-24 w-full max-w-xs flex-col items-center gap-3">{children}</div>
    </div>
  )
}

/** before there's a step: as high as one */
export const Moment = () => (
  <div className="flex h-41 items-center justify-center">
    <Spinner className="size-6" />
  </div>
)

const Below = ({ children }: { children: ReactNode }) => (
  <motion.p layout="position" className="mt-6 text-center text-[13px] text-subtle-foreground">
    {children}
  </motion.p>
)

interface StepsProps {
  emblem: ReactNode
  connecting: Connecting
  /** what there is to say when there's no step */
  connected: ReactNode
  /** it's connected, and works */
  well: boolean
  below: ReactNode
}

function Steps({ emblem, connecting: { step, done, ...on }, connected, well, below }: StepsProps) {
  const { shown, checking } = useShownStep(step)
  const kept = useKept()
  return (
    <LayoutGroup>
      <Emblem connected={!step && well}>{emblem}</Emblem>
      <Fading id={shown ? `${shown.kind}${shown.title}` : connected ? `connected${done}` : 'start'}>
        {shown ? <FlowView step={shown} checking={checking} kept={kept} {...on} /> : connected || <Moment />}
      </Fading>
      <Below>{below}</Below>
    </LayoutGroup>
  )
}

/** `again`: it's connected already, and what's wanted is another sign-in. */
export function ConnectApp({ app, again = false, onDone }: { app: ConnectorInfo; again?: boolean; onDone: () => void }) {
  const qc = useQueryClient()
  const [on, setOn] = useState(again || app.state === 'disabled' || app.link?.fix?.kind === 'connect')
  const [leaving, setLeaving] = useState(false)
  const now = useConnectApp(app.id, on)
  const c = (on && now.c) || app
  const { done } = now.connecting
  const link = c.link
  const trouble = !done && c.state !== 'ready' && c.state !== 'starting' ? (c.stateDetail ?? 'Try again in a moment.') : null
  const fix = link?.fix?.kind === 'open' ? link.fix : null
  const there = !!link && (done || (!on && c.state !== 'disabled'))
  // disconnected: here (also when that says it didn't quite work), or in another window
  const gone = !on && app.state === 'disabled'
  const left = useEffectEvent(onDone)
  useEffect(() => {
    if (gone) left()
  }, [gone])
  const disconnect = async () => {
    setLeaving(true)
    try {
      storeConnector(qc, await api.disconnectConnector(c.id))
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setLeaving(false)
    }
  }
  return (
    <Steps
      emblem={<IconTile name={c.icon} />}
      connecting={now.connecting}
      well={there && !trouble}
      connected={
        there ? (
          <Connected name={c.name} account={link.account} extra={link.extra} trouble={trouble} onSeen={done ? onDone : undefined}>
            {done ? null : (
              <>
                {fix ? <FixButton c={c} label={fix.label} size="lg" variant="primary" /> : null}
                <Button size={fix ? 'sm' : 'lg'} variant={fix ? 'quiet' : 'outline'} onClick={() => setOn(true)}>
                  Use another account
                </Button>
                <Button variant="quiet" size="sm" loading={leaving} onClick={() => void disconnect()}>
                  Disconnect
                </Button>
              </>
            )}
          </Connected>
        ) : null
      }
      below={
        <>
          {c.name}, through {link?.via}
        </>
      }
    />
  )
}

/** `again`: the account that needs a new sign-in. `onAdded`: it's there, before it has said so. */
export function ConnectMatrix({ again, onAdded, onDone }: { again?: string; onAdded?: (a: MatrixAccount) => void; onDone: () => void }) {
  const { added, connecting } = useConnectMatrix(location.origin, again)
  const tell = useEffectEvent((a: MatrixAccount) => onAdded?.(a))
  const there = connecting.done ? added : null
  useEffect(() => {
    if (there) tell(there)
  }, [there?.id])
  return (
    <Steps
      emblem={<IconTile name="message-circle" />}
      connecting={connecting}
      well={connecting.done}
      connected={connecting.done && added ? <Connected name="Matrix" account={added.userId} onSeen={onDone} /> : null}
      below="Matrix, for Element, Beeper and other chat apps"
    />
  )
}

/** What puts one right that's connected but not working: its app opened, or signed in again. */
export function FixButton({ c, label, onConnect, ...look }: { c: ConnectorInfo; label: string; onConnect?: () => void } & Pick<ButtonProps, 'variant' | 'size' | 'className'>) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const open = async () => {
    setBusy(true)
    try {
      await api.openConnectorApp(c.id)
      // until it's up
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 2_000))
        const now = await api.checkConnector(c.id)
        storeConnector(qc, now)
        if (now.state === 'ready') break
      }
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button variant="outline" size="sm" {...look} loading={busy} aria-label={`${label}: ${c.name}`} onClick={() => (c.link?.fix?.kind === 'open' ? void open() : onConnect?.())}>
      {label}
    </Button>
  )
}

/** Called off: nothing goes on behind the owner's back. */
export const stopConnecting = (what: string) => void (what === 'matrix' ? api.stopMatrixSetup() : api.cancelConnect(what)).catch(() => {})

/** The same in a dialog. It closes when it's done. */
export function ConnectDialog({ what, title, children, onClose }: { what: string; title: string; children: ReactNode; onClose: () => void }) {
  return (
    <Dialog
      open
      steady
      hideTitle
      title={title}
      onOpenChange={(o) => {
        if (o) return
        stopConnecting(what)
        onClose()
      }}
    >
      <div className="pt-8 pb-4">{children}</div>
    </Dialog>
  )
}
