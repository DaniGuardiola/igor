// The first thing anybody sees of igor, before one runs: set it up on this Mac, or show one that runs elsewhere.
// Later the same page changes which igor the window shows.
import { ArrowRight } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@web/components/ui/button'
import { Hint, Input, Label } from '@web/components/ui/input'
import { useSystemThemeSync } from '@web/lib/theme'
import { Frame, Hello, LEAVE, Part, Screen, useKey } from './frame'
import { shell, type ShellState } from './shell'

const GUIDE = 'https://github.com/DaniGuardiola/igor/blob/main/docs/phone.md#a-web-address'
const COST = 'It takes a few minutes and a 2.4 GB download.'

const wait = (seconds: number) => new Promise((r) => setTimeout(r, seconds * 1000))

/** `known` is null while the splash is on, which is over when `state` answers. */
export function Welcome({ known, state }: { known: ShellState | null; state: Promise<ShellState> }) {
  useSystemThemeSync()
  const [shown, setShown] = useState(known)
  const [elsewhere, setElsewhere] = useState<boolean | null>(null)
  const [leaving, setLeaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => void state.then(setShown), [state])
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
    <Frame splash={splash} leaving={leaving} drawing={!shown}>
      {splash ? null : !welcome ? (
        <Screen key="elsewhere" slow={!!error}>
          <Elsewhere state={shown} error={error} onHere={here} onBack={back} />
        </Screen>
      ) : (
        <Screen key="welcome" slow={elsewhere === null || !!error}>
          <Hello />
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
    </Frame>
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
