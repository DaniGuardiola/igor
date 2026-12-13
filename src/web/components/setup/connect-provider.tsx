// Signing in to a provider, on its own page: one button there, and igor notices when it's done. From another device than igor's
// machine the page can't come back by itself, so what it shows is pasted.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { LayoutGroup } from 'motion/react'
import { useEffect, useEffectEvent, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { BrainId, BrainStatus } from '@shared/types'
import { ComputerSetupCard, useComputerSetup } from '@web/components/computer/computer-setup'
import { BrainLogo } from '@web/components/status'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Dialog } from '@web/components/ui/dialog'
import { Input, SecretInput } from '@web/components/ui/input'
import { Spinner } from '@web/components/ui/spinner'
import { api, humanError } from '@client/api'
import { useStart } from '@client/connecting'
import { keys, storeBrain } from '@client/queries'
import { Connected, Emblem, Moment } from './connect-screen'
import { Fading, Problem, Waiting } from './flow-view'
import { StepTitle } from './step-frame'

/** Somebody is signed in (whether it can answer right now is another matter) */
export const isConnected = (b: BrainStatus) => !!b.account

export const accountLine = (b: BrainStatus) => (b.account ? [b.account.label, b.account.plan].filter(Boolean).join(' · ') : null)

/** what to bring back from the page when it can't come back by itself */
const PASTE: Record<BrainId, { detail: string; placeholder: string }> = {
  claude: { detail: 'You get a code there. Paste it here.', placeholder: 'Code' },
  chatgpt: { detail: 'The last page won’t load. That’s fine: paste its address here.', placeholder: 'http://127.0.0.1…' },
}
/** it should have come back by itself (igor opened over SSH, say) */
const ADDRESS = { detail: 'Paste its address here.', placeholder: 'http://localhost…' }

/** `again`: somebody is signed in already, and what's wanted is another account. */
export function ConnectProvider({ brain, again = false, onDone }: { brain: BrainStatus; again?: boolean; onDone: () => void }) {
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
      toast.error(humanError(e))
      void qc.invalidateQueries({ queryKey: keys.brains })
    },
  })

  const onComputer = unknown && !settling && !gone
  const there = isConnected(brain) && (done || !on)
  // it says no to this account
  const trouble = there && brain.state === 'unavailable' ? brain.detail : null
  return (
    <Fading id={onComputer ? 'computer' : 'provider'}>
      {onComputer ? (
        computer ? (
          <ComputerSetupCard status={computer} page />
        ) : (
          <Spinner className="mx-auto size-6" />
        )
      ) : (
        <LayoutGroup>
          <Emblem connected={there && !trouble}>
            <BrainLogo id={brain.id} className={`provider-${brain.id} size-16`} />
          </Emblem>
          <Fading id={there ? 'there' : unknown || gone ? 'unknown' : !brain.account && brain.state === 'unavailable' ? 'unavailable' : 'sign-in'}>
            {there ? (
              <Connected name={brain.name} account={accountLine(brain)} trouble={trouble} onSeen={done ? onDone : undefined}>
                {done ? null : (
                  <>
                    <Button size="lg" variant="outline" onClick={() => setOn(true)}>
                      Use another account
                    </Button>
                    <Button variant="quiet" size="sm" loading={signOut.isPending} onClick={() => signOut.mutate()}>
                      Sign out
                    </Button>
                  </>
                )}
              </Connected>
            ) : unknown || gone ? (
              <Moment />
            ) : !brain.account && brain.state === 'unavailable' ? (
              <Unavailable brain={brain} />
            ) : (
              <SignIn brain={brain} onSignedIn={() => setDone(true)} />
            )}
          </Fading>
        </LayoutGroup>
      )}
    </Fading>
  )
}

/** The same in a dialog. It closes when it's done. */
export function ProviderDialog({ brain, again, onClose }: { brain: BrainStatus; again?: boolean; onClose: () => void }) {
  const close = () => {
    stopSignIn(brain.id)
    onClose()
  }
  return (
    <Dialog open steady hideTitle title={brain.name} onOpenChange={(o) => !o && close()}>
      <div className="pt-8 pb-4">
        <ConnectProvider brain={brain} again={again} onDone={close} />
      </div>
    </Dialog>
  )
}

const POLL = 3_000

/** next to what was pressed, instead of a toast */
const shownHere = () => {}

/** Which sign-in's page was opened. The page it's on may be loaded again while the owner is away (a phone does that). */
const OPENED = 'igor.openedSignIn'

function useOpened(): [string | null, (which: string) => void] {
  const [opened, setOpened] = useState(() => {
    try {
      return sessionStorage.getItem(OPENED)
    } catch {
      return null
    }
  })
  return [
    opened,
    (which) => {
      setOpened(which)
      try {
        sessionStorage.setItem(OPENED, which)
      } catch {
        // blocked storage: it's only for after a reload
      }
    },
  ]
}

/** The owner went back. The screen that's on its way out must not take that for an interruption and start anew. */
const calledOff = new Set<BrainId>()

export const stopSignIn = (id: BrainId) => {
  calledOff.add(id)
  void api.cancelBrainLogin(id).catch(() => {})
}

function SignIn({ brain, onSignedIn }: { brain: BrainStatus; onSignedIn?: () => void }) {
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
  const [openedOne, setOpenedOne] = useOpened()
  const [key, setKey] = useState(false)
  /** the sign-in whose page didn't come back */
  const [lost, setLost] = useState<string | null>(null)
  const l = (start.going && login.data) || null
  const opened = !!l && openedOne === l.expiresAt

  // it's over: signed in, or it was cancelled somewhere else (igor started anew, say)
  const over = start.going && login.data === null && !key
  const ended = useEffectEvent(async () => {
    const list = await api.brains().catch(() => null)
    if (list) qc.setQueryData(keys.brains, list)
    void qc.invalidateQueries({ queryKey: keys.setup })
    if (list?.find((b) => b.id === id)?.account) onSignedIn?.()
    else if (!calledOff.has(id)) start.again()
  })
  useEffect(() => {
    if (over) void ended()
  }, [over])

  if (key) return <Key brain={brain} onBack={() => setKey(false)} onSaved={() => onSignedIn?.()} />

  const error = start.error ? start.error : l?.state === 'failed' ? (l.error ?? 'That didn’t work.') : login.error ? humanError(login.error) : null
  const paste = !l || !opened || l.state !== 'waiting' ? null : !l.returns ? PASTE[id] : lost === l.expiresAt ? ADDRESS : null
  return (
    <Screen title={l?.state === 'finishing' ? 'Almost there' : `Connect ${brain.name}`} detail={paste?.detail}>
      {error ? (
        <>
          <Problem>{error}</Problem>
          <Button size="lg" className="self-center" onClick={start.again}>
            Try again
          </Button>
        </>
      ) : l?.state === 'finishing' ? (
        <Spinner className="mx-auto size-6" />
      ) : l ? (
        <>
          {paste ? <Paste id={id} what={paste} onDone={(s) => (storeBrain(qc, s), onSignedIn?.())} /> : null}
          <a
            href={l.url}
            target="_blank"
            rel="noopener noreferrer"
            data-next={opened ? undefined : ''}
            onClick={() => setTimeout(() => setOpenedOne(l.expiresAt), 300)}
            className={buttonVariants({ variant: opened ? 'outline' : 'primary', size: paste ? 'md' : 'lg' })}
          >
            {opened ? 'Open it again' : `Continue with ${brain.name}`} <ExternalLink />
          </a>
          {opened && !paste ? (
            <>
              <Waiting />
              <Button variant="quiet" size="sm" className="self-center" onClick={() => setLost(l.expiresAt)}>
                The page didn’t load
              </Button>
            </>
          ) : null}
        </>
      ) : (
        <Button size="lg" loading>
          Continue with {brain.name}
        </Button>
      )}
      {id === 'claude' && !opened && l?.state !== 'finishing' ? (
        <Button variant="quiet" size="sm" className="self-center" onClick={() => setKey(true)}>
          Use an API key
        </Button>
      ) : null}
    </Screen>
  )
}

const Screen = ({ title, detail, children }: { title: string; detail?: string | null; children: ReactNode }) => (
  <>
    <div aria-live="polite">
      <StepTitle>{title}</StepTitle>
      {detail ? <p className="mx-auto mt-3 max-w-sm text-center text-[15px] leading-relaxed text-pretty text-muted-foreground">{detail}</p> : null}
    </div>
    <div className="mx-auto mt-8 flex min-h-32 w-full max-w-xs flex-col items-stretch gap-3">{children}</div>
  </>
)

/** Brought back, it goes by itself: with a paste into the field, or with the button, which does both. */
function Paste({ id, what, onDone }: { id: BrainId; what: typeof ADDRESS; onDone: (s: BrainStatus) => void }) {
  const [text, setText] = useState('')
  const field = useRef<HTMLInputElement>(null)
  // a refused one is marked, so the next one takes its place
  const submit = useMutation({ mutationFn: (code: string) => api.submitBrainCode(id, code), onSuccess: onDone, onError: () => field.current?.select() })
  const send = (code: string) => {
    if (code.trim() && !submit.isPending) submit.mutate(code.trim())
  }
  const paste = async () => {
    // it can say no
    const copied = (await navigator.clipboard.readText().catch(() => '')).trim()
    if (!copied) return field.current?.select()
    setText(copied)
    send(copied)
  }
  const canPaste = (!text.trim() || submit.isError) && !!navigator.clipboard?.readText
  return (
    <form
      className="space-y-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault()
        send(text)
      }}
    >
      <div className="flex gap-2">
        <Input
          ref={field}
          autoFocus
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            if (submit.isError) submit.reset()
          }}
          onPaste={(e) => {
            const { value, selectionStart, selectionEnd } = e.currentTarget
            // into the middle of something it's only text
            if (selectionEnd! - selectionStart! < value.length) return
            e.preventDefault()
            const code = e.clipboardData.getData('text')
            setText(code.trim())
            send(code)
          }}
          placeholder={what.placeholder}
          aria-label={what.detail}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="min-w-0 flex-1"
        />
        {canPaste ? (
          <Button size="lg" onClick={() => void paste()}>
            Paste
          </Button>
        ) : (
          <Button type="submit" size="lg" loading={submit.isPending} disabled={!text.trim()}>
            Finish
          </Button>
        )}
      </div>
      {submit.error ? <Problem>{humanError(submit.error)}</Problem> : null}
    </form>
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
    onError: shownHere,
  })
  return (
    <Screen title="Your API key" detail="You pay for what your assistants use.">
      <form
        className="space-y-3"
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          if (text.trim()) save.mutate()
        }}
      >
        <SecretInput autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="sk-ant-…" aria-label="API key" label="the key" autoComplete="off" spellCheck={false} />
        {save.error ? <Problem>{humanError(save.error)}</Problem> : null}
        <Button type="submit" size="lg" className="w-full" loading={save.isPending} disabled={!text.trim()}>
          Continue
        </Button>
      </form>
      <Button variant="quiet" size="sm" className="self-center" onClick={onBack}>
        Use a Claude plan
      </Button>
    </Screen>
  )
}

function Unavailable({ brain }: { brain: BrainStatus }) {
  const qc = useQueryClient()
  const [trying, setTrying] = useState(false)
  return (
    <Screen title={`${brain.name} doesn’t answer`} detail={brain.detail}>
      <Button
        size="lg"
        className="self-center"
        loading={trying}
        onClick={async () => {
          setTrying(true)
          await qc.refetchQueries({ queryKey: keys.brains })
          setTrying(false)
        }}
      >
        Try again
      </Button>
    </Screen>
  )
}
