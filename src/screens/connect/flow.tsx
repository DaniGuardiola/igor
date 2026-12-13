// One step of connecting something, whatever it is: igor's server says what it needs, this shows it (FlowStep).
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { useStepToShow, type Connecting, type FlowHandlers } from '@client/connecting'
import { found } from '@client/plugins'
import type { FlowField, FlowStep } from '@shared/types'
import { Button, Fading, Field, Icon, Input, pickText, Press, Progress, Scroll, Spinner, Text, View } from '@ui'
import { Check, Copy, ExternalLink, FileText } from '@ui/icons'
import { useCopy } from '../use-copy'
import { Emblem, Moment, Problem, StepTitle, Waiting } from './parts'

/** whether something is typed that would be lost: what's around it may ask before it closes */
export const Typing = createContext<(typed: boolean) => void>(() => {})

export function useTyping(typed: boolean) {
  const typing = useContext(Typing)
  useEffect(() => {
    typing(typed)
    return () => typing(false)
  }, [typing, typed])
}

/**
 * Passwords as they were typed, by the question they answered: asked the same again because something was wrong, the
 * password is still there. Only on this page; igor never sends one back.
 */
type Kept = Map<string, string>
const keptAs = (step: FlowStep, f: FlowField) => `${step.title}\n${f.key}`

interface StepsProps {
  emblem: ReactNode
  connecting: Connecting
  /** what there is to say when there's no step */
  connected: ReactNode
  /** it's connected, and works */
  well: boolean
}

export function Steps({ emblem, connecting: { step: now, done, ...on }, connected, well }: StepsProps) {
  const { step, checking } = useStepToShow(now)
  const kept = useRef<Kept>(new Map()).current
  return (
    <View>
      <Emblem connected={!step && well}>{emblem}</Emblem>
      <Fading id={step ? `${step.kind}${step.title}` : connected ? `connected${done}` : 'start'}>
        {step ? <FlowView step={step} checking={checking} kept={kept} {...on} /> : connected || <Moment />}
      </Fading>
    </View>
  )
}

function FlowView({ step, checking, kept, ...on }: { step: FlowStep; checking: boolean; kept: Kept } & FlowHandlers) {
  return (
    <View>
      <View role="status">
        <StepTitle>{step.title}</StepTitle>
        {step.detail ? <Text className="mt-3 w-full max-w-sm self-center text-center text-[15px] leading-relaxed text-pretty text-muted-foreground">{step.detail}</Text> : null}
      </View>
      <View className="mt-8 min-h-24 w-full max-w-xs gap-3 self-center">
        {step.kind === 'working' ? (
          step.progress === null ? (
            <View className="items-center">
              <Spinner className="size-6" />
            </View>
          ) : (
            <Progress value={step.progress} label={step.title} />
          )
        ) : step.kind === 'failed' ? (
          <View className="items-center">
            <Button size="lg" leads onPress={on.onRetry}>
              Try again
            </Button>
          </View>
        ) : step.kind === 'ask' ? (
          <Ask key={step.n} step={step} checking={checking} kept={kept} {...on} />
        ) : (
          <You key={step.n} step={step} onAct={on.onAct} />
        )}
      </View>
    </View>
  )
}

/** Something to do elsewhere. It was opened: then it's waited for, and the button is there for another go. */
function You({ step, onAct }: { step: FlowStep; onAct: FlowHandlers['onAct'] }) {
  const [opened, setOpened] = useState(false)
  const [copied, copy] = useCopy(step.code ?? '')
  return (
    <>
      {step.code ? (
        <Press label={copied ? 'Copied' : `Copy ${step.code}`} onPress={copy} className="relative mb-1 min-h-18 items-center justify-center rounded-2xl border bg-card px-11 hover:bg-accent/50">
          <Text className="font-mono text-[28px] font-semibold tracking-[0.08em]">{step.code}</Text>
          <View className="absolute right-4">
            <Icon of={copied ? Check : Copy} className="size-4.5 text-muted-foreground" />
          </View>
        </Press>
      ) : null}
      <StepAction step={step} again={opened} onAct={onAct} onOpen={step.code ? copy : undefined} onDone={() => setOpened(true)} />
      {opened || !step.action ? <Waiting /> : null}
    </>
  )
}

interface StepActionProps {
  step: FlowStep
  again?: boolean
  small?: boolean
  onAct: FlowHandlers['onAct']
  /** its page is about to open */
  onOpen?: () => void
  onDone?: () => void
}

function StepAction({ step, again, small, onAct, onOpen, onDone }: StepActionProps) {
  const [busy, setBusy] = useState(false)
  const a = step.action
  if (!a) return null
  const look = { variant: again || small ? ('outline' as const) : ('primary' as const), size: small ? ('md' as const) : ('lg' as const), leads: !again && !small }
  if (a.url) {
    const open = () => {
      onOpen?.()
      // not at once: on the Mac the page it opens takes the focus, and this one would change under the pointer
      setTimeout(() => onDone?.(), 300)
    }
    return (
      <Button {...look} icon={ExternalLink} href={a.url} onPress={open}>
        {a.label}
      </Button>
    )
  }
  const act = async () => {
    setBusy(true)
    const ok = await onAct(step.n)
    setBusy(false)
    if (ok) onDone?.()
  }
  return (
    <Button {...look} loading={busy} onPress={() => void act()}>
      {a.label}
    </Button>
  )
}

/** how long a code is: the sixth digit sends it */
const CODE = 6

function Ask({ step, checking, kept, onAnswer, onAct }: { step: FlowStep; checking: boolean; kept: Kept } & Omit<FlowHandlers, 'onRetry'>) {
  const [first] = useState<Record<string, string>>(() => Object.fromEntries(step.fields.map((f) => [f.key, f.value ?? (f.kind === 'secret' ? kept.get(keptAs(step, f)) : undefined) ?? ''])))
  const [values, setValues] = useState(first)
  const [sent, setSent] = useState<string | null>(null)
  const busy = sent ?? (checking ? 'form' : null)

  useTyping(!busy && step.fields.some((f) => values[f.key] && values[f.key] !== first[f.key]))

  const answer = async (what: string, v: Record<string, string>) => {
    if (busy) return
    setSent(what)
    for (const f of step.fields) if (f.kind === 'secret' && v[f.key]) kept.set(keptAs(step, f), v[f.key]!)
    // if it got there, the next step takes its place
    if (!(await onAnswer(step.n, v))) setSent(null)
  }
  const complete = (v: Record<string, string>) => step.fields.every((f) => v[f.key]?.trim())
  const submit = () => {
    if (complete(values)) void answer('form', values)
  }
  const change = (f: FlowField, more: Record<string, string>) => {
    const next = { ...values, ...more }
    setValues(next)
    if (f.kind === 'code' && step.fields.length === 1 && /^\d+$/.test(next[f.key]!) && next[f.key]!.length === CODE) void answer('form', next)
  }
  // all there already: what was refused is most likely the password
  const toType = step.fields.find((f) => !values[f.key]) ?? step.fields.find((f) => f.kind === 'secret') ?? step.fields[0]

  if (!step.fields.length)
    return (
      <>
        {step.error ? <Problem>{step.error}</Problem> : null}
        <StepAction step={step} onAct={onAct} />
        <Choices step={step} busy={busy} onPick={(id) => void answer(id, { choice: id })} />
      </>
    )
  return (
    <>
      <View className="gap-4">
        {step.fields.map((f) => (
          <Asked key={f.key} field={f} values={values} focus={f === toType} disabled={!!busy} onChange={(v) => change(f, v)} onSubmit={submit} />
        ))}
      </View>
      {step.error ? <Problem>{step.error}</Problem> : null}
      <View className="mt-1 flex-row gap-2">
        <StepAction step={step} small onAct={onAct} />
        <View className="flex-1">
          <Button size={step.action ? 'md' : 'lg'} onPress={submit} loading={busy === 'form'} disabled={!complete(values) || !!busy}>
            Continue
          </Button>
        </View>
      </View>
      {step.choices.map((c) => (
        <View key={c.id} className="items-center">
          <Button variant="quiet" size="sm" loading={busy === c.id} disabled={!!busy} onPress={() => void answer(c.id, { choice: c.id })}>
            {c.label}
          </Button>
        </View>
      ))}
    </>
  )
}

interface AskedProps {
  field: FlowField
  values: Record<string, string>
  focus: boolean
  disabled: boolean
  onChange: (values: Record<string, string>) => void
  onSubmit: () => void
}

function Asked({ field: f, values, focus, disabled, onChange, onSubmit }: AskedProps) {
  const value = values[f.key] ?? ''
  if (f.kind === 'file') {
    const name = `${f.key}Name`
    const pick = async () => {
      const file = await pickText()
      if (file) onChange({ [f.key]: file.text, [name]: file.name })
    }
    return (
      <View>
        <Button variant="outline" size="lg" icon={FileText} disabled={disabled} label={`${f.label}: ${values[name] ?? 'choose a file'}`} onPress={() => void pick()}>
          {values[name] ?? `Choose ${f.label.toLowerCase()}`}
        </Button>
        {f.help ? <Text className="mt-1.5 text-center text-[13px] text-muted-foreground">{f.help}</Text> : null}
      </View>
    )
  }
  const code = f.kind === 'code'
  return (
    <Field label={f.label} help={f.help}>
      <Input
        label={f.label}
        kind={code ? 'code' : 'name'}
        secret={f.kind === 'secret'}
        autoFocus={focus}
        value={value}
        // a code is pasted as "123 456"
        onChange={(v) => onChange({ [f.key]: code ? v.replace(/[\s-]/g, '') : v })}
        placeholder={f.placeholder}
        onSubmit={onSubmit}
        className={code ? 'text-center tracking-[0.3em]' : undefined}
      />
    </Field>
  )
}

/** more than this many are looked through by typing */
const MANY = 8
/** with one more the first is what most people want; a longer list is of equals */
const FEW = 2

/** Picking one is the whole question. */
function Choices({ step, busy, onPick }: { step: FlowStep; busy: string | null; onPick: (id: string) => void }) {
  const [query, setQuery] = useState('')
  if (step.choices.length <= MANY) {
    const hasFirst = !step.action && step.choices.length <= FEW
    return step.choices.map((c, i) => (
      <Button key={c.id} variant={hasFirst && i === 0 ? 'primary' : 'outline'} leads={hasFirst && i === 0} size="lg" loading={busy === c.id} disabled={!!busy} onPress={() => onPick(c.id)}>
        {c.label}
      </Button>
    ))
  }
  return (
    <>
      <Input label="Search" placeholder="Search" kind="name" autoFocus value={query} onChange={setQuery} />
      <Scroll className="h-72 rounded-2xl border bg-card">
        {step.choices
          .filter((c) => found(query, { name: c.label, description: '' }))
          .map((c) => (
            <Press key={c.id} disabled={!!busy} onPress={() => onPick(c.id)} className="-mt-px min-h-11 w-full flex-row items-center justify-between gap-3 border-t px-4 hover:bg-accent/50">
              <Text className="text-[14.5px]">{c.label}</Text>
              {busy === c.id ? <Spinner /> : null}
            </Press>
          ))}
      </Scroll>
    </>
  )
}
