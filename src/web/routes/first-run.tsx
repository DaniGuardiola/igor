// /new without any assistant yet: your name, a first assistant, the apps, where to chat, and what it thinks with. The computer
// downloads meanwhile, and only the last step may have to wait for it. Where you are is in the address, and what was typed stays
// (client/remembered.ts), so Back, a reload and a restart lose nothing. The assistant is made by the last button.
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { useState, type ComponentProps, type ReactNode } from 'react'
import type { BrainStatus, MatrixAccount } from '@shared/types'
import { ComputerSetupCard, useComputerSetup } from '@web/components/computer/computer-setup'
import { ComputerRing } from '@web/components/setup/computer-ring'
import { AppsToConnect, type AppsPlace, ConnectList, ConnectRow } from '@web/components/setup/connect-list'
import { ConnectProvider, stopSignIn } from '@web/components/setup/connect-provider'
import { ConnectApp, Connected, ConnectMatrix, Emblem, IconTile, stopConnecting } from '@web/components/setup/connect-screen'
import { PickProvider } from '@web/components/setup/pick-provider'
import { BigInput, Next, StepFrame, StepTitle } from '@web/components/setup/step-frame'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button, buttonVariants } from '@web/components/ui/button'
import { NewAssistantFields } from '@screens/new-assistant'
import { api, humanError } from '@client/api'
import { isConnected } from '@client/brains'
import { forget, useRemembered } from '@client/remembered'
import { stepFor, STEPS, type Step } from '@client/first-run'
import { browserTimezone } from '@client/format'
import { useMakeAssistant, useNewAssistant } from '@client/new-assistant'
import { host } from '@client/host'
import { isYours, usePlugins } from '@client/plugins'
import { useConnectors, useMatrixAccounts, useProfile, useSaveProfile } from '@client/queries'

export function FirstRun({ brains }: { brains: BrainStatus[] }) {
  const navigate = useNavigate()
  const search = useSearch({ from: '/new' })
  const profile = useProfile().data
  // there when their step comes
  useConnectors()
  usePlugins()
  useMatrixAccounts()
  const [assistant, setAssistant] = useNewAssistant()
  const [apps] = useState<AppsPlace>({ order: [], all: false, opened: null })
  const make = useMakeAssistant()
  const isMaking = make.isPending || make.isSuccess
  const step = stepFor(search.step ?? 'you', profile?.name ?? '', assistant.name)
  const open = step === search.step ? search.open : undefined
  const at = STEPS.indexOf(step)

  const go = (to: Step, what?: string, back = false) =>
    void navigate({
      to: '/new',
      search: { ...(to !== 'you' && { step: to }), ...(what && { open: what }) },
      // the list it was opened from, not one more page to go back through
      replace: back && to === step,
      resetScroll: !(back && to === step),
      viewTransition: { types: [back ? 'back' : 'forward'] },
    })
  const list = () => go(step, undefined, true)
  const next = () => go(STEPS[at + 1]!)
  const back = () => {
    if (isMaking) return
    if (!open) return go(STEPS[at - 1]!, undefined, true)
    if (step === 'providers') stopSignIn(open as BrainStatus['id'])
    else stopConnecting(open)
    list()
  }

  const connected = brains.filter(isConnected)
  const used = connected.find((b) => b.id === assistant.brain) ?? connected[0]
  const provider = step === 'providers' ? brains.find((b) => b.id === open) : undefined
  const meet = () => {
    if (!used || isMaking) return
    make.mutate({ ...assistant, brain: used.id }, { onSuccess: ({ slug }) => void navigate({ to: '/a/$slug', params: { slug }, replace: true, viewTransition: true }) })
  }

  return (
    <StepFrame at={at} of={STEPS.length} onBack={at > 0 ? back : undefined} corner={<ComputerRing quiet={step === 'providers'} />}>
      {step === 'you' ? (
        <You onNext={next} />
      ) : step === 'assistant' ? (
        <>
          <StepTitle>Your first assistant</StepTitle>
          <div className="mt-8">
            <NewAssistantFields value={assistant} onChange={setAssistant} onSubmit={() => assistant.name.trim() && next()} />
          </div>
          <Next>
            <Continue disabled={!assistant.name.trim()} onClick={next} />
          </Next>
        </>
      ) : step === 'connections' ? (
        open ? (
          <App key={open} id={open} onDone={list} />
        ) : (
          <Connections place={apps} onOpen={(id) => go(step, id)} onNext={next} />
        )
      ) : step === 'channels' ? (
        open ? (
          <Matrix name={assistant.name.trim()} onDone={list} />
        ) : (
          <Channels onOpen={() => go(step, 'matrix')} onNext={next} />
        )
      ) : provider ? (
        <ConnectProvider
          key={provider.id}
          brain={provider}
          onDone={() => {
            setAssistant({ brain: provider.id })
            list()
          }}
        />
      ) : (
        <>
          <PickProvider name={assistant.name.trim()} brains={brains} used={connected.length > 1 ? used?.id : undefined} onUse={(id) => setAssistant({ brain: id })} onOpen={(id) => go(step, id)} />
          <ComputerTrouble />
          <Next>
            {used ? (
              <Button size="lg" className="max-w-full min-w-40" disabled={isMaking} aria-busy={isMaking} onClick={meet}>
                <AgentAvatar name={assistant.name} src={assistant.picture} size={24} className={isMaking ? 'face' : undefined} />
                <span className="truncate">Meet {assistant.name.trim()}</span>
              </Button>
            ) : null}
          </Next>
        </>
      )}
    </StepFrame>
  )
}

const Continue = ({ children = 'Continue', disabled, onClick }: { children?: ReactNode; disabled?: boolean; onClick: () => void }) => (
  <Button size="lg" variant={children === 'Continue' ? 'primary' : 'outline'} className="min-w-40" disabled={disabled} onClick={onClick}>
    {children}
  </Button>
)

function You({ onNext }: { onNext: () => void }) {
  const profile = useProfile().data
  const save = useSaveProfile()
  const [{ typed }, setTyped] = useRemembered<{ typed: string | null }>('igor.yourName', { typed: null })
  const name = typed ?? profile?.name ?? ''
  const submit = () => {
    if (!name.trim() || save.isPending) return
    // the zone they picked themselves stays
    save.mutate(
      { name: name.trim(), ...(profile?.name ? {} : { timezone: browserTimezone() }) },
      {
        onSuccess: () => {
          forget('igor.yourName')
          onNext()
        },
      },
    )
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <StepTitle>What’s your name?</StepTitle>
      <BigInput autoFocus value={name} onChange={(e) => setTyped({ typed: e.target.value })} aria-label="Your name" autoComplete="given-name" className="mt-8" />
      <Next>
        <Button type="submit" size="lg" className="min-w-40" loading={save.isPending} disabled={!name.trim()}>
          Continue
        </Button>
      </Next>
      <div className="mt-3 flex justify-center">
        <Link to="/restore" viewTransition={{ types: ['forward'] }} className={buttonVariants({ variant: 'quiet' })}>
          Restore from a backup
        </Link>
      </div>
    </form>
  )
}

function Connections({ onNext, ...list }: ComponentProps<typeof AppsToConnect> & { onNext: () => void }) {
  const { data } = useConnectors()
  return (
    <>
      <StepTitle>Connect your apps</StepTitle>
      <div className="mt-8">
        <AppsToConnect {...list} />
      </div>
      <Next>
        <Continue onClick={onNext}>{data?.some(isYours) ? 'Continue' : 'Not now'}</Continue>
      </Next>
    </>
  )
}

function App({ id, onDone }: { id: string; onDone: () => void }) {
  const { data: connectors } = useConnectors()
  const { data: plugins } = usePlugins()
  const app = connectors?.find((c) => c.id === id) ?? plugins?.find((p) => p.id === id)
  return app ? <ConnectApp app={app} onDone={onDone} /> : null
}

/** the one the assistant gets */
const free = (accounts?: MatrixAccount[]) => accounts?.find((a) => a.state === 'ready')

function Channels({ onOpen, onNext }: { onOpen: () => void; onNext: () => void }) {
  const mine = free(useMatrixAccounts().data)
  return (
    <>
      <StepTitle>Where else do you chat?</StepTitle>
      <div className="mt-8">
        <ConnectList>
          <ConnectRow icon="/matrix.svg" name="Matrix" line={mine?.userId ?? 'Element, Beeper and others'} ready={!!mine} action={mine ? undefined : 'Connect'} onOpen={onOpen} />
        </ConnectList>
      </div>
      <Next>
        <Continue onClick={onNext}>{mine ? 'Continue' : 'Not now'}</Continue>
      </Next>
    </>
  )
}

function Matrix({ name, onDone }: { name: string; onDone: () => void }) {
  const { data, refetch } = useMatrixAccounts()
  // as it was when this was opened: what's connected here is shown by ConnectMatrix
  const [mine, setMine] = useState<MatrixAccount | null>()
  const [leaving, setLeaving] = useState(false)
  if (mine === undefined && data) setMine(free(data) ?? null)
  if (mine === undefined) return null
  if (!mine) return <ConnectMatrix name={name} onDone={onDone} />
  return (
    <>
      <Emblem connected>
        <IconTile name="/matrix.svg" />
      </Emblem>
      <Connected name="Matrix" account={mine.userId}>
        <Button
          variant="outline"
          size="lg"
          loading={leaving}
          onClick={async () => {
            setLeaving(true)
            try {
              await api.removeMatrixAccount(mine.id)
              await refetch()
              onDone()
            } catch (e) {
              host.error(humanError(e))
              setLeaving(false)
            }
          }}
        >
          Disconnect
        </Button>
      </Connected>
    </>
  )
}

/** Why the computer couldn't start, where it's needed */
function ComputerTrouble() {
  const c = useComputerSetup()
  return c && (c.state === 'stopped' || c.state === 'unavailable') ? <ComputerSetupCard status={c} className="mt-4" /> : null
}
