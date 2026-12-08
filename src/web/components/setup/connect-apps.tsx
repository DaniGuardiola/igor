// The apps an assistant could use, with a Connect button each. What connecting one takes comes up when it's pressed.
import { useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ConnectorInfo } from '@shared/types'
import { ConnectNotice, ConnectorSettings, InstallNotice, StatusNotice } from '@web/components/connector-setup'
import { ConnectorIcon } from '@web/components/icons'
import { Button } from '@web/components/ui/button'
import { Dialog } from '@web/components/ui/dialog'
import { Skeleton } from '@web/components/ui/misc'
import { Spinner } from '@web/components/ui/spinner'
import { api, humanError } from '@web/lib/api'
import { storeConnector, useConnector, useConnectorConnect, useConnectorToggle } from '@web/lib/queries'

/** The one whose Connect was pressed, until it works or it's called off. */
interface Pressed {
  id: string
  /** it was off before */
  turnedOn: boolean
}

export function ConnectApps({ connectors }: { connectors: ConnectorInfo[] | undefined }) {
  const qc = useQueryClient()
  const toggle = useConnectorToggle()
  const ask = useConnectorConnect()
  const list = useRef<HTMLUListElement>(null)
  const [pressed, setPressed] = useState<Pressed | null>(null)
  const [open, setOpen] = useState(false)
  const now = connectors?.find((c) => c.id === pressed?.id)
  /** those that only need a click; they stay on top when they have had it */
  const [first, setFirst] = useState<string[]>([])
  const found = connectors?.filter((c) => c.found && !first.includes(c.id)) ?? []
  if (found.length) setFirst([...first, ...found.map((c) => c.id)])

  const connect = async (c: ConnectorInfo) => {
    const press: Pressed = { id: c.id, turnedOn: c.state === 'disabled' }
    setPressed(press)
    if (!press.turnedOn) return
    try {
      await toggle.mutateAsync({ id: c.id, enabled: true })
    } catch {
      setPressed((p) => (p === press ? null : p)) // why was said already
    }
  }

  const latest = useRef(pressed)
  useEffect(() => {
    latest.current = pressed
  }, [pressed])
  const done = (press: Pressed) => {
    if (latest.current !== press) return // another one was pressed meanwhile
    setOpen(false)
    setPressed(null)
    // its button is gone, and what had the focus with it
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(press.id)}"]`)?.focus({ preventScroll: true }))
  }

  // on: it works, or it says what it needs
  const step = !now || now.state === 'disabled' ? null : now.state
  const onStep = useEffectEvent(async () => {
    if (!now || !pressed || !step) return
    if (step === 'ready') {
      // it's there; whether it lets igor in shows when that's tried
      try {
        const info = await api.checkConnector(now.id)
        storeConnector(qc, info)
        if (info.state === 'ready') done(pressed)
      } catch (e) {
        toast.error(humanError(e))
        done(pressed)
      }
    } else if (step !== 'starting') {
      setOpen(true)
      // the app asks its person, and pressing Connect is why they'd expect it to
      if (now.connect?.state === 'needed' && !now.connect.error && !open) ask.mutate({ id: now.id })
    }
  })
  useEffect(() => void onStep(), [pressed, step])

  const close = () => {
    setOpen(false)
    setPressed(null)
    if (!now || !pressed) return
    // a download goes on by itself; anything else was called off
    const off = () => pressed.turnedOn && now.install?.state !== 'installing' && toggle.mutate({ id: now.id, enabled: false })
    if (now.connect?.state === 'waiting') ask.mutate({ id: now.id, cancel: true }, { onSettled: off })
    else off()
  }

  if (!connectors) return <Skeleton className="h-80 rounded-3xl" />
  const sorted = [...connectors].sort((a, b) => Number(first.includes(b.id)) - Number(first.includes(a.id)))
  return (
    <>
      <ul ref={list} className="divide-y overflow-hidden rounded-3xl border bg-card shadow-soft">
        {sorted.map((c) => {
          const busy = c.id === pressed?.id || c.state === 'starting' || c.install?.state === 'installing'
          return (
            <li key={c.id} data-id={c.id} tabIndex={-1} className="flex h-[3.75rem] items-center gap-3 pr-3 pl-4 outline-none">
              <ConnectorIcon name={c.icon} className="size-5 shrink-0 text-foreground/75" />
              <span className="min-w-0 flex-1 truncate text-[15px] font-medium">{c.name}</span>
              {c.state === 'ready' && !busy ? (
                <span className="flex items-center gap-1.5 pr-1.5 text-[13.5px] font-medium text-success">
                  <Check className="size-4" strokeWidth={2.5} /> Connected
                </span>
              ) : (
                // it keeps the focus while it's busy, for when its dialog closes
                <Button variant="outline" size="sm" aria-label={`Connect ${c.name}`} aria-disabled={busy} aria-busy={busy} className="min-w-[5.25rem]" onClick={() => !busy && void connect(c)}>
                  {busy ? <Spinner className="size-4" /> : 'Connect'}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
      {pressed && now ? <ConnectDialog key={pressed.id} id={pressed.id} name={now.name} open={open} onClose={close} /> : null}
    </>
  )
}

function ConnectDialog({ id, name, open, onClose }: { id: string; name: string; open: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const { data: c } = useConnector(id)
  const [checking, setChecking] = useState(false)
  const [typed, setTyped] = useState(false)
  const check = async () => {
    setChecking(true)
    try {
      const info = await api.checkConnector(id)
      storeConnector(qc, info)
      if (info.state !== 'ready') toast(info.stateDetail ?? `${info.name} still isn’t ready.`)
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setChecking(false)
    }
  }
  const elsewhere = !!c?.connect || (!!c?.install && c.install.state !== 'installed')
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Connect ${name}`}
      filled={typed}
      footer={
        elsewhere || typed ? undefined : (
          <Button variant="outline" loading={checking} onClick={() => void check()}>
            Check again
          </Button>
        )
      }
    >
      {c ? (
        <div className="space-y-5 pb-2">
          <InstallNotice c={c} />
          <ConnectNotice c={c} />
          <StatusNotice c={c} />
          {c.settings.length > 0 && !c.custom ? <ConnectorSettings c={c} onDirty={setTyped} /> : null}
        </div>
      ) : (
        <Skeleton className="mb-3 h-24 rounded-xl" />
      )}
    </Dialog>
  )
}
