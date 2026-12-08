// /new without any assistant yet: one step after the other to a first one that's ready to go. Where you are is in the
// address, so Back and a reload work. The rest of igor waits until there is somebody to use it with.
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router'
import { useEffect, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { Agent, BrainStatus, SetupState } from '@shared/types'
import { AvatarPicker } from '@web/components/avatar-picker'
import { ConnectApps } from '@web/components/setup/connect-apps'
import { ConnectProvider, isConnected } from '@web/components/setup/connect-provider'
import { PickProvider } from '@web/components/setup/pick-provider'
import { StepFrame, StepTitle } from '@web/components/setup/step-frame'
import { Button } from '@web/components/ui/button'
import { Input } from '@web/components/ui/input'
import { api, humanError } from '@web/lib/api'
import { STEPS, type Step } from '@web/lib/first-run'
import { keys, useConnectors, useProfile, useSaveProfile } from '@web/lib/queries'
import { browserTimezone } from '@web/lib/utils'

export function FirstRun({ brains }: { brains: BrainStatus[] }) {
  const navigate = useNavigate()
  const search = useSearch({ from: '/new' })
  const brain = brains.find((b) => b.id === search.with)
  const asked: Step = (brain && search.step) || 'provider'
  // nothing after it works without
  const step = brain && asked !== 'provider' && !isConnected(brain) ? 'connect' : asked

  // here, so it outlives a look at the step before
  const [first, setFirst] = useState<Draft>({ name: '', job: '', picture: null })
  const go = (to: Step, b = brain, replace = false) => void navigate({ to: '/new', search: to === 'provider' || !b ? {} : { step: to, with: b.id }, replace, viewTransition: true })
  const back: Partial<Record<Step, Step>> = { connect: 'provider', apps: 'provider', you: 'apps', assistant: 'you' }
  const before = back[step]

  return (
    <StepFrame at={STEPS.indexOf(step)} of={STEPS.length} onBack={before && (() => go(before))}>
      {step === 'provider' || !brain ? (
        <PickProvider brains={brains} onPick={(b) => go(isConnected(b) ? 'apps' : 'connect', b)} />
      ) : step === 'connect' ? (
        <ConnectProvider brain={brain} onConnected={() => go('apps', brain, true)} />
      ) : step === 'apps' ? (
        <Apps onNext={() => go('you')} />
      ) : step === 'you' ? (
        <You onNext={() => go('assistant')} />
      ) : (
        <First brain={brain} draft={first} onDraft={setFirst} />
      )}
    </StepFrame>
  )
}

function Apps({ onNext }: { onNext: () => void }) {
  const connectors = useConnectors()
  const any = connectors.data?.some((c) => c.state === 'ready')
  return (
    <>
      <StepTitle>Connect your apps</StepTitle>
      <div className="mt-8">
        {connectors.error && !connectors.data ? <p className="text-center text-[14.5px] text-muted-foreground">{humanError(connectors.error)}</p> : <ConnectApps connectors={connectors.data} />}
      </div>
      <Next>
        <Button size="lg" variant={any ? 'primary' : 'outline'} className="min-w-40" onClick={onNext}>
          {any ? 'Continue' : 'Not now'}
        </Button>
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
}

function First({ brain, draft, onDraft }: { brain: BrainStatus; draft: Draft; onDraft: (d: Draft) => void }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const router = useRouter()
  const { name, job, picture } = draft
  const [making, setMaking] = useState(false)
  useEffect(() => void router.preloadRoute({ to: '/a/$slug', params: { slug: '-' } }), [router])
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim() || making) return
    setMaking(true)
    try {
      const agent = await api.createAgent({ name: name.trim(), description: job.trim(), instructions: '', brain: brain.id, avatar: picture, hello: true })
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

const Next = ({ children }: { children: ReactNode }) => <div className="mt-8 flex justify-center">{children}</div>
