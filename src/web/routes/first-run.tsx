// /new without any assistant yet: the providers, the apps, where to chat, and then a first one that's ready to go. Several of
// each, and only a provider has to be. Where you are is in the address, so Back and a reload work. The rest of igor waits until
// there is somebody to use it with.
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import type { BrainStatus } from '@shared/types'
import { ComputerSetupCard, useComputerSetup } from '@web/components/computer/computer-setup'
import { ConnectList, ConnectRow, fixLabel, linkLine } from '@web/components/setup/connect-list'
import { ConnectProvider, stopSignIn } from '@web/components/setup/connect-provider'
import { isConnected } from '@client/brains'
import { ConnectApp, ConnectMatrix, stopConnecting } from '@web/components/setup/connect-screen'
import { BLANK, NewAssistantForm } from '@web/components/setup/new-assistant-form'
import { PickProvider } from '@web/components/setup/pick-provider'
import { BigInput, Next, StepFrame, StepTitle } from '@web/components/setup/step-frame'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Skeleton } from '@web/components/ui/misc'
import { humanError } from '@client/api'
import { STEPS, type Step } from '@client/first-run'
import { useConnectors, useMatrixAccounts, useProfile, useSaveProfile } from '@client/queries'
import { browserTimezone } from '@client/format'

export function FirstRun({ brains }: { brains: BrainStatus[] }) {
  const navigate = useNavigate()
  const search = useSearch({ from: '/new' })
  const connectors = useConnectors()
  const computer = useComputerSetup()
  const connected = brains.filter(isConnected)
  // nothing after it works without one
  const step: Step = (connected.length && search.step) || 'providers'
  const open = step === (search.step ?? 'providers') ? search.open : undefined

  // here, so it outlives a look at the step before
  const [assistant, setAssistant] = useState(BLANK)
  const go = (to: Step, what?: string, replace = false) =>
    void navigate({ to: '/new', search: { ...(to !== 'providers' && { step: to }), ...(what && { open: what }) }, replace, viewTransition: true })
  // the list it was opened from, not one more page to go back through
  const list = () => go(step, undefined, true)

  const at = STEPS.indexOf(step)
  const provider = step === 'providers' ? brains.find((b) => b.id === open) : undefined
  const app = step === 'connections' ? connectors.data?.find((c) => c.id === open) : undefined
  const matrix = step === 'channels' && open === 'matrix'
  const back = () => {
    if (provider) stopSignIn(provider.id)
    else if (app || matrix) stopConnecting(open!)
    if (provider || app || matrix) list()
    else go(STEPS[at - 1]!)
  }

  return (
    <StepFrame at={at} of={STEPS.length} onBack={provider || app || matrix || at > 0 ? back : undefined}>
      {provider ? (
        <ConnectProvider key={provider.id} brain={provider} onDone={list} />
      ) : app ? (
        <ConnectApp key={app.id} app={app} onDone={list} />
      ) : matrix ? (
        <ConnectMatrix onDone={list} />
      ) : step === 'providers' ? (
        <>
          <PickProvider title="Connect a provider" brains={brains} onPick={(b) => go('providers', b.id)} />
          {computer && (computer.state === 'stopped' || computer.state === 'unavailable') && !computer.setup ? <ComputerSetupCard status={computer} className="mt-4" /> : null}
          <Next>{connected.length ? <Continue onClick={() => go('connections')} /> : <Restore />}</Next>
          {connected.length ? (
            <div className="mt-3 flex justify-center">
              <Restore />
            </div>
          ) : null}
        </>
      ) : step === 'connections' ? (
        <Connections onOpen={(id) => go('connections', id)} onNext={() => go('channels')} />
      ) : step === 'channels' ? (
        <Channels onOpen={() => go('channels', 'matrix')} onNext={() => go('you')} />
      ) : step === 'you' ? (
        <You onNext={() => go('assistant')} />
      ) : (
        <NewAssistantForm first brains={connected} value={assistant} onChange={setAssistant} />
      )}
    </StepFrame>
  )
}

const Restore = () => (
  <Link to="/restore" viewTransition className={buttonVariants({ variant: 'quiet' })}>
    Restore from a backup
  </Link>
)

const Continue = ({ any = true, onClick }: { any?: boolean; onClick: () => void }) => (
  <Button size="lg" variant={any ? 'primary' : 'outline'} className="min-w-40" onClick={onClick}>
    {any ? 'Continue' : 'Not now'}
  </Button>
)

function Connections({ onOpen, onNext }: { onOpen: (id: string) => void; onNext: () => void }) {
  const { data, error } = useConnectors()
  const apps = data?.filter((c) => c.link)
  return (
    <>
      <StepTitle>Connect your apps</StepTitle>
      <div className="mt-8">
        {apps ? (
          <ConnectList>
            {apps.map((c) => (
              <ConnectRow key={c.id} icon={c.icon} name={c.name} line={linkLine(c)} ready={c.state === 'ready'} action={fixLabel(c)} onOpen={() => onOpen(c.id)} />
            ))}
          </ConnectList>
        ) : error ? (
          <p className="text-center text-[14.5px] text-muted-foreground">{humanError(error)}</p>
        ) : (
          <Skeleton className="h-80 rounded-3xl" />
        )}
      </div>
      <Next>
        <Continue any={!!apps?.some((c) => c.state !== 'disabled')} onClick={onNext} />
      </Next>
    </>
  )
}

function Channels({ onOpen, onNext }: { onOpen: () => void; onNext: () => void }) {
  const accounts = useMatrixAccounts().data
  const mine = accounts?.find((a) => a.state === 'ready')
  return (
    <>
      <StepTitle>Where do you want to chat?</StepTitle>
      <div className="mt-8">
        <ConnectList>
          <ConnectRow icon="monitor" name="igor" line="Right here" ready />
          <ConnectRow
            icon="message-circle"
            name="Matrix"
            line={mine ? mine.userId : 'Element, Beeper and others'}
            ready={!!mine}
            action={mine ? undefined : 'Connect'}
            onOpen={mine || !accounts ? undefined : onOpen}
          />
        </ConnectList>
      </div>
      <Next>
        <Continue onClick={onNext} />
      </Next>
    </>
  )
}

function You({ onNext }: { onNext: () => void }) {
  const profile = useProfile()
  const save = useSaveProfile()
  const [typed, setTyped] = useState<string | null>(null)
  const name = typed ?? profile.data?.name ?? ''
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim() || save.isPending) return
    // the zone they picked themselves stays
    save.mutate({ name: name.trim(), ...(profile.data?.name ? {} : { timezone: browserTimezone() }) }, { onSuccess: onNext })
  }
  return (
    <form onSubmit={submit}>
      <StepTitle>What’s your name?</StepTitle>
      <BigInput autoFocus value={name} onChange={(e) => setTyped(e.target.value)} aria-label="Your name" autoComplete="given-name" className="mt-8" />
      <Next>
        <Button type="submit" size="lg" className="min-w-40" loading={save.isPending} disabled={!name.trim()}>
          Continue
        </Button>
      </Next>
    </form>
  )
}
