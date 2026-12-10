// One step of connecting something, whatever it is: igor's server says what it needs, this shows it (FlowStep).
import { ExternalLink } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react'
import type { FlowField, FlowStep } from '@shared/types'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Hint, Input, Label, SecretInput } from '@web/components/ui/input'
import { Spinner } from '@web/components/ui/spinner'
import { cn } from '@web/lib/utils'
import { StepTitle } from './step-frame'

export interface FlowHandlers {
  /** false: it didn't get there, or it was too late */
  onAnswer: (n: number, values: Record<string, string>) => Promise<boolean>
  onAct: (n: number) => Promise<boolean>
  onRetry: () => void
}

/** A step comes in as the last one goes. */
export function Fading({ id, children }: { id: string | number; children: ReactNode }) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div key={id} layout="position" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}>
        {children}
      </motion.div>
    </AnimatePresence>
  )
}

/**
 * Passwords as they were typed, by the question they answered: asked the same again because something was wrong, the
 * password is still there. Only on this page; igor never sends one back.
 */
export type Kept = Map<string, string>
const keptAs = (step: FlowStep, f: FlowField) => `${step.title}\n${f.key}`

/** for one thing being connected: it lasts while its page is open */
export const useKept = (): Kept => useRef<Kept>(new Map()).current

export function FlowView({ step, checking, kept, ...on }: { step: FlowStep; checking: boolean; kept?: Kept } & FlowHandlers) {
  return (
    <>
      <div aria-live="polite">
        <StepTitle>{step.title}</StepTitle>
        {step.detail ? <p className="mx-auto mt-3 max-w-sm text-center text-[15px] leading-relaxed text-pretty text-muted-foreground">{step.detail}</p> : null}
      </div>
      <div className="mx-auto mt-8 flex min-h-24 w-full max-w-xs flex-col items-stretch gap-3">
        {step.kind === 'working' ? (
          <Working step={step} />
        ) : step.kind === 'failed' ? (
          <Button size="lg" className="self-center" onClick={on.onRetry}>
            Try again
          </Button>
        ) : step.kind === 'ask' ? (
          <Ask key={step.n} step={step} checking={checking} kept={kept} {...on} />
        ) : (
          <You key={step.n} step={step} onAct={on.onAct} />
        )}
      </div>
    </>
  )
}

/** While an answer is being looked at, the question stays: nothing jumps when it comes back with what was wrong. */
export function useShownStep(step: FlowStep | null): { shown: FlowStep | null; checking: boolean } {
  const [asked, setAsked] = useState<FlowStep | null>(null)
  if (step?.kind === 'ask' && step !== asked) setAsked(step)
  const checking = !!asked && step?.kind === 'working' && step.title === asked.title
  return { shown: checking ? asked : step, checking }
}

function Working({ step }: { step: FlowStep }) {
  const pct = step.progress === null ? null : Math.round(step.progress * 100)
  return pct === null ? (
    <Spinner className="mx-auto size-6" />
  ) : (
    <div role="progressbar" aria-label={step.title} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full bg-brand transition-[width] duration-500" style={{ width: `${pct}%` }} />
    </div>
  )
}

/** Something to do elsewhere. It was opened: then it's waited for, and the button is there for another go. */
function You({ step, onAct }: { step: FlowStep; onAct: FlowHandlers['onAct'] }) {
  const [opened, setOpened] = useState(false)
  return (
    <>
      <StepAction step={step} again={opened} onAct={onAct} onDone={() => setOpened(true)} />
      {opened || !step.action ? <Waiting /> : null}
    </>
  )
}

export const Waiting = ({ children = 'Waiting for you' }: { children?: ReactNode }) => (
  <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.4 }} className="flex items-center justify-center gap-2 text-[13.5px] text-muted-foreground">
    <Spinner className="size-3.5" /> {children}
  </motion.p>
)

function StepAction({ step, again, small, onAct, onDone }: { step: FlowStep; again?: boolean; small?: boolean; onAct: FlowHandlers['onAct']; onDone?: () => void }) {
  const [busy, setBusy] = useState(false)
  const a = step.action
  if (!a) return null
  const look = { variant: again || small ? ('outline' as const) : ('primary' as const), size: small ? ('md' as const) : ('lg' as const) }
  if (a.url)
    return (
      // not at once: on the Mac the page it opens takes the focus, and this one would change under the pointer
      <a href={a.url} target="_blank" rel="noopener noreferrer" className={buttonVariants(look)} onClick={() => setTimeout(() => onDone?.(), 300)}>
        <span className="truncate">{a.label}</span> <ExternalLink />
      </a>
    )
  return (
    <Button
      {...look}
      loading={busy}
      onClick={async () => {
        setBusy(true)
        const ok = await onAct(step.n)
        setBusy(false)
        if (ok) onDone?.()
      }}
    >
      {a.label}
    </Button>
  )
}

function Ask({ step, checking, kept, onAnswer, onAct }: { step: FlowStep; checking: boolean; kept?: Kept } & Omit<FlowHandlers, 'onRetry'>) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(step.fields.map((f) => [f.key, f.value ?? (f.kind === 'secret' ? kept?.get(keptAs(step, f)) : undefined) ?? ''])),
  )
  const [sent, setSent] = useState<string | null>(null)
  const busy = sent ?? (checking ? 'form' : null)
  const answer = async (what: string, v: Record<string, string>) => {
    if (busy) return
    setSent(what)
    for (const f of step.fields) if (f.kind === 'secret' && v[f.key]) kept?.set(keptAs(step, f), v[f.key]!)
    // if it got there, the next step takes its place
    if (!(await onAnswer(step.n, v))) setSent(null)
  }
  const complete = step.fields.every((f) => values[f.key]?.trim())
  const firstEmpty = step.fields.find((f) => !values[f.key])?.key ?? step.fields.at(-1)?.key
  // with nothing to fill in, picking one is the whole question
  const only = step.fields.length === 0
  return (
    <>
      {step.fields.length > 0 ? (
        <form
          className="space-y-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            if (complete) void answer('form', values)
          }}
        >
          {step.fields.map((f) => (
            <Field key={f.key} field={f} value={values[f.key] ?? ''} focus={f.key === firstEmpty} wrong={!!step.error} onChange={(v) => setValues((x) => ({ ...x, [f.key]: v }))} />
          ))}
          {step.error ? <Problem>{step.error}</Problem> : null}
          <div className="flex gap-2">
            <StepAction step={step} small onAct={onAct} />
            <Button type="submit" size={step.action ? 'md' : 'lg'} className="flex-1" loading={busy === 'form'} disabled={!complete || !!busy}>
              Continue
            </Button>
          </div>
        </form>
      ) : (
        <>
          {step.error ? <Problem>{step.error}</Problem> : null}
          <StepAction step={step} onAct={onAct} />
        </>
      )}
      {step.choices.map((c, i) => (
        <Button
          key={c.id}
          variant={!only ? 'quiet' : i === 0 && !step.action ? 'primary' : 'outline'}
          size={only ? 'lg' : 'sm'}
          className={cn(!only && 'self-center')}
          loading={busy === c.id}
          disabled={!!busy}
          onClick={() => void answer(c.id, { choice: c.id })}
        >
          {c.label}
        </Button>
      ))}
    </>
  )
}

export const Problem = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="text-center text-[13.5px] leading-snug break-words text-destructive">
    {children}
  </p>
)

function Field({ field: f, value, focus, wrong, onChange }: { field: FlowField; value: string; focus: boolean; wrong: boolean; onChange: (v: string) => void }) {
  const id = `flow-${f.key}`
  const props = {
    id,
    autoFocus: focus,
    value,
    onChange: (e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value),
    placeholder: f.placeholder,
    autoComplete: f.kind === 'code' ? 'one-time-code' : 'off',
    autoCapitalize: 'none',
    autoCorrect: 'off',
    spellCheck: false,
    'aria-invalid': wrong || undefined,
    'aria-describedby': f.help ? `${id}-help` : undefined,
  }
  return (
    <div>
      <Label htmlFor={id}>{f.label}</Label>
      {f.kind === 'secret' ? (
        <SecretInput {...props} label={f.label.toLowerCase()} />
      ) : (
        <Input {...props} inputMode={f.kind === 'code' ? 'numeric' : undefined} className={cn(f.kind === 'code' && 'text-center font-mono tracking-[0.2em]')} />
      )}
      {f.help ? <Hint id={`${id}-help`}>{f.help}</Hint> : null}
    </div>
  )
}
