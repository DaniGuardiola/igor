// Signing in to a provider, on its own page: one button there, and igor notices when it's done. From another device than igor's
// machine the page can't come back by itself, so what it shows is pasted.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { api, humanError } from '@client/api'
import { accountLine, isConnected } from '@client/brains'
import { computerTitle, setupWords, useComputerSetup, useStartComputer } from '@client/computer'
import { useStart } from '@client/connecting'
import { host } from '@client/host'
import { keys, storeBrain } from '@client/queries'
import type { BrainId, BrainStatus, ComputerStatus } from '@shared/types'
import { BrainLogo, Button, Fading, Input, paste, Progress, Spinner, Text, View } from '@ui'
import { ExternalLink } from '@ui/icons'
import { useTyping } from './flow'
import { Connected, Emblem, Moment, Problem, StepTitle, Waiting } from './parts'
import { Software } from './software'

/** what to bring back from the page when it can't come back by itself */
const PASTE: Record<BrainId, { detail: string; placeholder: string }> = {
  claude: { detail: 'You get a code there. Paste it here.', placeholder: 'Code' },
  chatgpt: { detail: 'The last page won’t load. That’s fine: paste its address here.', placeholder: 'http://127.0.0.1…' },
}
/** it should have come back by itself (igor opened over SSH, say) */
const ADDRESS = { detail: 'Paste its address here.', placeholder: 'http://localhost…' }

/** `again`: somebody is signed in already, and what's wanted is another account. `software`: what it runs, and its updates (settings). */
export function ConnectProvider({ brain, again = false, software = false, onDone }: { brain: BrainStatus; again?: boolean; software?: boolean; onDone: () => void }) {
  const qc = useQueryClient()
  const computer = useComputerSetup()
  const [on, setOn] = useState(again || !isConnected(brain))
  const [done, setDone] = useState(false)
  // whether Claude is signed in is only known once the computer is up; it answers any moment then (an event says so; this covers a missed one)
  const unknown = brain.state === 'waiting' && !brain.account
  const settling = unknown && computer?.state === 'running'
  useEffect(() => {
    if (!settling) return
    const t = setInterval(() => void qc.invalidateQueries({ queryKey: keys.brains }), 2_500)
    return () => clearInterval(t)
  }, [settling, qc])
  // signed in here, in another window, or all along, it turns out
  const was = useRef(brain.account)
  useEffect(() => {
    if (!was.current && brain.account) setDone(true)
    was.current = brain.account
  }, [brain.account])
  // signed out: here (also when that says it didn't quite work), or in another window
  const gone = !on && !brain.account
  const left = useEffectEvent(onDone)
  useEffect(() => {
    if (gone) left()
  }, [gone])

  const signOut = useMutation({
    mutationFn: () => api.signOutBrain(brain.id),
    onSuccess: (s) => storeBrain(qc, s),
    onError: (e) => {
      host.error(humanError(e))
      void qc.invalidateQueries({ queryKey: keys.brains })
    },
  })

  if (unknown && !settling && !gone) return computer ? <Computer status={computer} /> : <Moment />
  const there = isConnected(brain) && (done || !on)
  // it says no to this account
  const trouble = there && brain.state === 'unavailable' ? brain.detail : null
  const refused = !brain.account && brain.state === 'unavailable'
  return (
    <View>
      <Emblem connected={there && !trouble}>
        <BrainLogo id={brain.id} className={`provider-${brain.id} size-16`} />
      </Emblem>
      <Fading id={there ? 'there' : unknown || gone ? 'unknown' : refused ? 'unavailable' : 'sign-in'}>
        {there ? (
          <Connected name={brain.name} account={accountLine(brain)} trouble={trouble} onSeen={done ? onDone : undefined}>
            {done ? null : (
              <>
                <Button size="lg" variant="outline" onPress={() => setOn(true)}>
                  Use another account
                </Button>
                <Button variant="quiet" size="sm" loading={signOut.isPending} onPress={() => signOut.mutate()}>
                  Sign out
                </Button>
                {software ? <Software brain={brain} /> : null}
              </>
            )}
          </Connected>
        ) : unknown || gone ? (
          <Moment />
        ) : refused ? (
          <Unavailable brain={brain} />
        ) : (
          <SignIn brain={brain} onSignedIn={() => setDone(true)} />
        )}
      </Fading>
    </View>
  )
}

/** Nobody knows who is signed in before the computer is up. */
function Computer({ status: c }: { status: ComputerStatus }) {
  const { start, starting } = useStartComputer()
  const going = c.state === 'starting' || starting
  const fraction = c.setup?.fraction
  return (
    <Step title={computerTitle(going ? { ...c, state: 'starting' } : c)} detail={going ? setupWords(c.setup) : c.detail}>
      {!going ? (
        <Button size="lg" leads onPress={start}>
          {c.failed ? 'Try again' : 'Start'}
        </Button>
      ) : fraction == null ? (
        <Busy />
      ) : (
        <Progress value={fraction} label="Setting up the computer" />
      )}
    </Step>
  )
}

const Busy = () => (
  <View className="items-center">
    <Spinner className="size-6" />
  </View>
)

const POLL = 3_000

/** Which sign-in's page was opened. The page it's on may be loaded again while the owner is away (a phone does that). */
const OPENED = 'openedSignIn'

/** The owner went back. The screen that's on its way out must not take that for an interruption and start anew. */
const calledOff = new Set<BrainId>()

export const stopSignIn = (id: BrainId) => {
  calledOff.add(id)
  void api.cancelBrainLogin(id).catch(() => {})
}

function SignIn({ brain, onSignedIn }: { brain: BrainStatus; onSignedIn: () => void }) {
  const qc = useQueryClient()
  const id = brain.id
  // the link is there when the button is: one click is all it takes
  const start = useStart(async () => {
    calledOff.delete(id)
    const l = await api.startBrainLogin(id)
    await qc.cancelQueries({ queryKey: keys.brainLogin(id) })
    qc.setQueryData(keys.brainLogin(id), l)
  })
  const login = useQuery({
    queryKey: keys.brainLogin(id),
    queryFn: () => api.brainLogin(id),
    enabled: start.going,
    staleTime: 0,
    // brains.changed says when it's over; this covers a missed event
    refetchInterval: (q) => (q.state.data && q.state.data.state !== 'failed' ? POLL : false),
  })
  const [openedOne, setOpenedOne] = useState(() => host.store.get(OPENED))
  const [key, setKey] = useState(false)
  /** the sign-in whose page didn't come back */
  const [lost, setLost] = useState<string | null>(null)
  const l = (start.going && login.data) || null
  /** which one it is, for as long as it lasts */
  const it = l?.expiresAt ?? ''
  const opened = !!l && openedOne === it

  // it's over: signed in, or it was cancelled somewhere else (igor started anew, say)
  const over = start.going && login.data === null && !key
  const ended = useEffectEvent(async () => {
    const list = await api.brains().catch(() => null)
    if (list) qc.setQueryData(keys.brains, list)
    if (list?.find((b) => b.id === id)?.account) onSignedIn()
    else if (!calledOff.has(id)) start.again()
  })
  useEffect(() => {
    if (over) void ended()
  }, [over])

  if (key) return <Key brain={brain} onBack={() => setKey(false)} onSaved={onSignedIn} />

  const error = start.error ? start.error : l?.state === 'failed' ? (l?.error ?? 'That didn’t work.') : login.error ? humanError(login.error) : null
  const bring = !l || !opened || l.state !== 'waiting' ? null : !l.returns ? PASTE[id] : lost === it ? ADDRESS : null
  const open = () => {
    host.store.set(OPENED, it)
    setTimeout(() => setOpenedOne(it), 300)
  }
  return (
    <Step title={l?.state === 'finishing' ? 'Almost there' : `Connect ${brain.name}`} detail={bring?.detail}>
      {error ? (
        <>
          <Problem>{error}</Problem>
          <Button size="lg" leads onPress={start.again}>
            Try again
          </Button>
        </>
      ) : l?.state === 'finishing' ? (
        <Busy />
      ) : l ? (
        <>
          {bring ? <Bring id={id} what={bring} onDone={(s) => (storeBrain(qc, s), onSignedIn())} /> : null}
          <Button variant={opened ? 'outline' : 'primary'} size={bring ? 'md' : 'lg'} leads={!opened} icon={ExternalLink} href={l.url} onPress={open}>
            {opened ? 'Open it again' : `Continue with ${brain.name}`}
          </Button>
          {opened && !bring ? (
            <>
              <Waiting />
              <Other onPress={() => setLost(it)}>The page didn’t load</Other>
            </>
          ) : null}
        </>
      ) : (
        <Button size="lg" loading>
          {`Continue with ${brain.name}`}
        </Button>
      )}
      {id === 'claude' && !opened && l?.state !== 'finishing' ? <Other onPress={() => setKey(true)}>Use an API key</Other> : null}
    </Step>
  )
}

const Step = ({ title, detail, children }: { title: string; detail?: string | null; children: ReactNode }) => (
  <View>
    <View role="status">
      <StepTitle>{title}</StepTitle>
      {detail ? <Text className="mt-3 w-full max-w-sm self-center text-center text-[15px] leading-relaxed text-pretty text-muted-foreground">{detail}</Text> : null}
    </View>
    <View className="mt-8 min-h-32 w-full max-w-xs gap-3 self-center">{children}</View>
  </View>
)

const Other = ({ onPress, children }: { onPress: () => void; children: string }) => (
  <View className="items-center">
    <Button variant="quiet" size="sm" onPress={onPress}>
      {children}
    </Button>
  </View>
)

/** nobody types this much at once: it was pasted */
const PASTED = 5

/** Brought back, it goes by itself: with a paste into the field, or with the button, which does both. */
function Bring({ id, what, onDone }: { id: BrainId; what: typeof ADDRESS; onDone: (s: BrainStatus) => void }) {
  const [text, setText] = useState('')
  const submit = useMutation({ mutationFn: (code: string) => api.submitBrainCode(id, code), onSuccess: onDone, onError: () => {} })
  const send = (code: string) => {
    if (code.trim() && !submit.isPending) submit.mutate(code.trim())
  }
  const change = (next: string) => {
    if (submit.isError) submit.reset()
    setText(next)
    if (!text && next.length >= PASTED) send(next)
  }
  const canPaste = !!paste && (!text.trim() || submit.isError)
  return (
    <>
      <View className="flex-row items-center gap-2">
        <View className="min-w-0 flex-1">
          <Input label={what.detail} kind="name" autoFocus value={text} onChange={change} placeholder={what.placeholder} onSubmit={() => send(text)} />
        </View>
        {canPaste ? (
          <Button
            size="lg"
            onPress={async () => {
              const copied = await paste!()
              setText(copied)
              send(copied)
            }}
          >
            Paste
          </Button>
        ) : (
          <Button size="lg" loading={submit.isPending} disabled={!text.trim()} onPress={() => send(text)}>
            Finish
          </Button>
        )}
      </View>
      {submit.error ? <Problem>{humanError(submit.error)}</Problem> : null}
    </>
  )
}

function Key({ brain, onBack, onSaved }: { brain: BrainStatus; onBack: () => void; onSaved: () => void }) {
  const qc = useQueryClient()
  const [text, setText] = useState('')
  const save = useMutation({
    mutationFn: () => api.saveBrainKey(brain.id, text.trim()),
    onSuccess: (s) => {
      storeBrain(qc, s)
      onSaved()
    },
    // said next to the button
    onError: () => {},
  })
  const submit = () => {
    if (text.trim()) save.mutate()
  }
  useTyping(!!text && !save.isPending && !save.isSuccess)
  return (
    <Step title="Your API key" detail="You pay for what your assistants use.">
      <Input secret label="API key" autoFocus value={text} onChange={setText} placeholder="sk-ant-…" onSubmit={submit} />
      {save.error ? <Problem>{humanError(save.error)}</Problem> : null}
      <Button size="lg" loading={save.isPending} disabled={!text.trim()} onPress={submit}>
        Continue
      </Button>
      <Other onPress={onBack}>Use a Claude plan</Other>
    </Step>
  )
}

function Unavailable({ brain }: { brain: BrainStatus }) {
  const qc = useQueryClient()
  const [trying, setTrying] = useState(false)
  return (
    <Step title={`${brain.name} doesn’t answer`} detail={brain.detail}>
      <Button
        size="lg"
        leads
        loading={trying}
        onPress={async () => {
          setTrying(true)
          await qc.refetchQueries({ queryKey: keys.brains })
          setTrying(false)
        }}
      >
        Try again
      </Button>
    </Step>
  )
}
