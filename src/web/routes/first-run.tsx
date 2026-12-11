// /new without any assistant yet: the providers, the apps, where to chat, and then a first one that's ready to go. Several of
// each, and only a provider has to be. Where you are is in the address, so Back and a reload work. The rest of igor waits until
// there is somebody to use it with.
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router'
import { useEffect, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { Agent, BrainId, BrainStatus, SetupState } from '@shared/types'
import { AvatarPicker } from '@web/components/avatar-picker'
import { ComputerSetupCard, useComputerSetup } from '@web/components/computer/computer-setup'
import { ConnectList, ConnectRow, fixLabel, linkLine } from '@web/components/setup/connect-list'
import { ConnectProvider, isConnected, stopSignIn } from '@web/components/setup/connect-provider'
import { ConnectApp, ConnectMatrix, stopConnecting } from '@web/components/setup/connect-screen'
import { PickProvider } from '@web/components/setup/pick-provider'
import { StepFrame, StepTitle } from '@web/components/setup/step-frame'
import { BrainLogo } from '@web/components/status'
import { Button } from '@web/components/ui/button'
import { Input } from '@web/components/ui/input'
import { Skeleton } from '@web/components/ui/misc'
import { Segmented } from '@web/components/ui/segmented'
import { api, humanError } from '@web/lib/api'
import { STEPS, type Step } from '@web/lib/first-run'
import { keys, useConnectors, useMatrixAccounts, useProfile, useSaveProfile } from '@web/lib/queries'
import { browserTimezone } from '@web/lib/utils'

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
  const [first, setFirst] = useState<Draft>({ name: '', job: '', picture: null, brain: null })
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
          <Next>{connected.length ? <Continue onClick={() => go('connections')} /> : null}</Next>
        </>
      ) : step === 'connections' ? (
        <Connections onOpen={(id) => go('connections', id)} onNext={() => go('channels')} />
      ) : step === 'channels' ? (
        <Channels onOpen={() => go('channels', 'matrix')} onNext={() => go('you')} />
      ) : step === 'you' ? (
        <You onNext={() => go('assistant')} />
      ) : (
        <First brains={connected} draft={first} onDraft={setFirst} />
      )}
    </StepFrame>
  )
}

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

interface Draft {
  name: string
  job: string
  picture: string | null
  brain: BrainId | null
}

function First({ brains, draft, onDraft }: { brains: BrainStatus[]; draft: Draft; onDraft: (d: Draft) => void }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const router = useRouter()
  const { name, job, picture } = draft
  const brain = brains.find((b) => b.id === draft.brain) ?? brains[0]!
  const [making, setMaking] = useState(false)
  useEffect(() => void router.preloadRoute({ to: '/a/$slug', params: { slug: '-' } }), [router])
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim() || making) return
    setMaking(true)
    try {
      // also after a reload onto this step; with several, Settings says which
      const ready = (await qc.fetchQuery({ queryKey: keys.matrixAccounts, queryFn: api.matrixAccounts })).filter((a) => a.state === 'ready')
      const matrix = ready.length === 1 ? ready[0] : undefined
      const agent = await api.createAgent({ name: name.trim(), description: job.trim(), instructions: '', brain: brain.id, avatar: picture, hello: true, ...(matrix && { matrixBotId: matrix.id }) })
      qc.setQueryData(keys.agents, (list: Agent[] | undefined) => [...(list ?? []).filter((a) => a.id !== agent.id), agent])
      // before the refetch lands, or the first run starts over
      qc.setQueryData(keys.setup, (s: SetupState | undefined) => (s ? { ...s, hasAgents: true } : s))
      void qc.invalidateQueries({ queryKey: keys.setup })
      void navigate({ to: '/a/$slug', params: { slug: agent.slug }, replace: true, viewTransition: true })
    } catch (err) {
      toast.error(humanError(err))
      setMaking(false)
    }
  }
  return (
    <form onSubmit={submit}>
      <StepTitle>Your first assistant</StepTitle>
      <div className="mt-8 flex justify-center">
        <AvatarPicker name={name} value={picture} onChange={(p) => onDraft({ ...draft, picture: p })} size={88} className={making ? 'face' : undefined} />
      </div>
      <BigInput autoFocus value={name} onChange={(e) => onDraft({ ...draft, name: e.target.value })} aria-label="Their name" placeholder="Name" autoComplete="off" className="mt-5" />
      <Input
        value={job}
        onChange={(e) => onDraft({ ...draft, job: e.target.value })}
        aria-label="What they’re for"
        placeholder="What for? (optional)"
        autoComplete="off"
        maxLength={300}
        className="mx-auto mt-3 block max-w-xs text-center"
      />
      {brains.length > 1 ? (
        <div className="mt-4 flex justify-center">
          <Segmented
            aria-label="Provider"
            value={brain.id}
            onChange={(id) => onDraft({ ...draft, brain: id })}
            options={brains.map((b) => ({ value: b.id, label: b.name, icon: <BrainLogo id={b.id} className="size-4" /> }))}
          />
        </div>
      ) : null}
      <Next>
        <Button type="submit" size="lg" className="max-w-full min-w-40" loading={making} disabled={!name.trim()}>
          <span className="truncate">{name.trim() ? `Meet ${name.trim()}` : 'Meet them'}</span>
        </Button>
      </Next>
    </form>
  )
}

const BigInput = ({ className, ...props }: ComponentProps<'input'>) => (
  <Input maxLength={60} {...props} className={`mx-auto block h-14 max-w-xs rounded-2xl text-center text-[19px] font-medium sm:text-[19px] ${className ?? ''}`} />
)

/** as high as its button, also when there isn't one yet */
const Next = ({ children }: { children: ReactNode }) => <div className="mt-8 flex h-11 justify-center">{children}</div>
