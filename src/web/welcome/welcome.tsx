// The first thing anybody sees of igor, before one runs: set it up on this Mac, or show one that runs elsewhere.
// Later the same page changes which igor the window shows.
import { ArrowRight } from 'lucide-react'
import { AnimatePresence, motion, stagger, useReducedMotion, type Variants } from 'motion/react'
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { Logo } from '@web/components/shell/logo'
import { Button } from '@web/components/ui/button'
import { Hint, Input, Label } from '@web/components/ui/input'
import { isDesktopApp } from '@web/lib/desktop'
import { useSystemThemeSync } from '@web/lib/theme'
import { cn } from '@web/lib/utils'
import { shell, type ShellState } from './shell'

const GUIDE = 'https://github.com/DaniGuardiola/igor/blob/main/docs/phone.md#a-web-address'
const COST = 'It takes a few minutes and a 2.4 GB download.'
/** how long the mark takes back to the middle, where the app's cover has it */
const LEAVE = 0.45

const wait = (seconds: number) => new Promise((r) => setTimeout(r, seconds * 1000))

/** wherever the focus is */
function useKey(key: string, onPress: (e: KeyboardEvent) => void) {
  const on = useEffectEvent((e: KeyboardEvent) => {
    // held down, it may be from what opened the app
    if (e.key === key && !e.repeat) onPress(e)
  })
  useEffect(() => {
    addEventListener('keydown', on)
    return () => removeEventListener('keydown', on)
  }, [])
}

/** `known` is null while the splash is on, which is over when `state` answers. */
export function Welcome({ known, state }: { known: ShellState | null; state: Promise<ShellState> }) {
  useSystemThemeSync()
  const [shown, setShown] = useState(known)
  const [elsewhere, setElsewhere] = useState<boolean | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => void state.then(setShown), [state])
  const calm = useReducedMotion()
  // the button stays there while it fades, for a second click
  const asked = useRef(false)

  const here = async () => {
    if (asked.current) return
    asked.current = true
    setError('')
    setLeaving(true)
    await wait(LEAVE)
    try {
      await shell.here()
    } catch (e) {
      setError((e as Error).message)
      setLeaving(false)
      asked.current = false
    }
  }

  const back = () => {
    void shell.back()
    if (!shown?.current) setElsewhere(false)
  }

  const splash = !shown || leaving
  const welcome = !splash && !shown.current && !elsewhere
  // as in the Mac's own dialogs; with the focus on a button it is for that one
  useKey('Enter', (e) => {
    if (welcome && e.target === document.body) void here()
  })

  return (
    <main className="flex min-h-dvh flex-col items-center px-6 pt-[max(3.5rem,calc(50dvh-14.5rem))] pb-6 text-center">
      <div className="size-14 shrink-0">
        {/* it moves; with Reduce Motion it goes, and comes back in its other place */}
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={calm && splash ? 'middle' : 'top'}
            layout={!calm}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.15 } }}
            transition={{ duration: calm ? 0.25 : leaving ? LEAVE : 0.75, ease: [0.5, 0, 0.1, 1] }}
            className={splash ? 'fixed inset-0 m-auto size-10' : 'size-14'}
          >
            <Logo className={cn('size-full', !shown && !isDesktopApp() && 'splash')} />
          </motion.div>
        </AnimatePresence>
      </div>
      <AnimatePresence mode="wait">
        {splash ? null : !welcome ? (
          <Screen key="elsewhere" slow={!!error}>
            <Elsewhere state={shown} error={error} onHere={here} onBack={back} />
          </Screen>
        ) : (
          <Screen key="welcome" slow={elsewhere === null || !!error}>
            <Part>
              <h1 className="text-[34px] leading-[1.15] font-semibold tracking-[-0.03em] sm:text-[40px]">Welcome to igor</h1>
              <p className="mx-auto mt-3 max-w-[22rem] text-[17px] leading-relaxed text-balance text-muted-foreground">Personal assistants that get things done for you, even while you’re away.</p>
            </Part>
            <Part className="mt-[clamp(1.5rem,5dvh,2.5rem)]">
              <Button size="lg" className="h-auto min-h-12 max-w-full px-7 py-2 text-[16px] whitespace-normal" autoFocus={!!error} onClick={() => void here()}>
                Set up igor on this Mac
              </Button>
              <Problem>{error}</Problem>
              <p className="mx-auto mt-4 max-w-[20rem] text-[13.5px] leading-relaxed text-balance text-muted-foreground">{COST} Your assistants get a computer of their own.</p>
            </Part>
            <Part className="mt-[clamp(1rem,4dvh,2rem)]">
              <Button
                variant="ghost"
                className="h-auto min-h-9 max-w-full py-1.5 whitespace-normal"
                autoFocus={elsewhere === false && !error}
                onClick={() => {
                  setError('')
                  setElsewhere(true)
                }}
              >
                Use an igor that runs somewhere else <ArrowRight className="text-muted-foreground" />
              </Button>
            </Part>
          </Screen>
        )}
      </AnimatePresence>
    </main>
  )
}

function Elsewhere({ state: { current, machine, hereExists }, error, onHere, onBack }: { state: ShellState; error: string; onHere: () => void; onBack: () => void }) {
  const [address, setAddress] = useState('')
  const [problem, setProblem] = useState('')
  const [connecting, setConnecting] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  useKey('Escape', onBack)
  const connect = async () => {
    setProblem('')
    setConnecting(true)
    try {
      await shell.elsewhere(address.trim())
    } catch (e) {
      setProblem((e as Error).message)
      setConnecting(false)
      field.current?.focus()
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (address.trim() && !connecting) void connect()
      }}
    >
      <Part>
        <h1 className="text-[28px] leading-[1.2] font-semibold tracking-[-0.025em] sm:text-[32px]">{current ? 'Connect to an igor' : 'Connect to your igor'}</h1>
        <p className="mx-auto mt-2.5 max-w-[23rem] text-[15.5px] leading-relaxed text-balance text-muted-foreground">
          {!current ? 'This app becomes its window.' : current.kind === 'here' ? `This window shows igor on ${machine}.` : `This window is for igor at ${new URL(current.address).host}.`}
          {current?.kind === 'elsewhere' ? null : (
            <>
              <br />
              {current ? 'That one keeps running.' : 'Nothing gets installed on this Mac.'}
            </>
          )}
        </p>
      </Part>
      <Part className="mt-[clamp(1rem,4dvh,2rem)] text-left">
        <Label htmlFor="address">Address or link</Label>
        <Input
          id="address"
          ref={field}
          autoFocus
          value={address}
          onChange={(e) => {
            setAddress(e.target.value)
            setProblem('')
          }}
          readOnly={connecting}
          placeholder="igor.example.com"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={!!problem}
          aria-describedby="address-hint"
        />
        <Problem>{problem}</Problem>
        <Hint id="address-hint" className="leading-relaxed">
          In that igor’s Settings, under Web access.{' '}
          <a className="text-foreground underline underline-offset-2" href={GUIDE} target="_blank" rel="noreferrer">
            How to get one
          </a>
          <br />A link from <code className="text-[12px] text-foreground">igor open</code> works, too.
        </Hint>
      </Part>
      <Part className="mt-[clamp(1rem,4dvh,1.75rem)] flex gap-2">
        <Button variant="quiet" size="lg" onClick={onBack}>
          Back
        </Button>
        <Button type="submit" size="lg" className="flex-1" loading={connecting} disabled={!address.trim()}>
          Connect
        </Button>
      </Part>
      {current?.kind === 'elsewhere' ? (
        <Part className="mt-[clamp(1rem,4dvh,1.5rem)] border-t pt-[clamp(1rem,4dvh,1.5rem)]">
          <Button variant="outline" disabled={connecting} onClick={onHere}>
            {hereExists ? 'Use igor on this Mac' : 'Set up igor on this Mac'}
          </Button>
          <Problem>{error}</Problem>
          {hereExists ? null : <p className="mt-2.5 text-[13.5px] text-muted-foreground">{COST}</p>}
        </Part>
      ) : null}
    </form>
  )
}

const Problem = ({ children }: { children: string }) =>
  children ? (
    <p role="alert" className="mt-3 text-[13.5px] leading-relaxed text-pretty text-destructive">
      {children}
    </p>
  ) : null

const PART: Variants = { before: { opacity: 0, y: 10 }, there: { opacity: 1, y: 0, transition: { duration: 0.5, ease: [0.2, 0.7, 0.2, 1] } } }

/** Its parts appear one after the other; `slow`: when the mark is on its way up from the middle. */
function Screen({ slow, children }: { slow?: boolean; children: ReactNode }) {
  const calm = useReducedMotion()
  const delay = calm ? stagger(0, { startDelay: slow ? 0.15 : 0 }) : stagger(slow ? 0.09 : 0.03, { startDelay: slow ? 0.45 : 0 })
  return (
    <motion.div
      initial="before"
      animate="there"
      exit={{ opacity: 0, transition: { duration: 0.15 } }}
      variants={{ there: { transition: { delayChildren: delay } } }}
      className="mt-[clamp(1.25rem,4dvh,1.75rem)] w-full max-w-[25rem]"
    >
      {children}
    </motion.div>
  )
}
const Part = ({ className, children }: { className?: string; children: ReactNode }) => (
  <motion.div variants={PART} className={className}>
    {children}
  </motion.div>
)
