// The live, editable profile of an assistant being set up (right side of /new/<id>, a bottom sheet on
// phones). Every edit saves on its own; what the assistant changes in the chat shows up here as it
// happens. The assistant hears about your edits on its next turn (the server tells it).
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Check, ChevronDown, MessageSquare, Plus } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useRef, useState, type ReactNode, type RefObject } from 'react'
import { toast } from 'sonner'
import type { AgentDetail, UpdateAgentInput } from '@shared/api'
import type { Agent, ConnectorInfo, OwnerProfile, SetupState } from '@shared/types'
import { AvatarPicker } from '@web/components/avatar-picker'
import { ConnectorIcon } from '@web/components/icons'
import { BrainMark, brainState } from '@web/components/status'
import { TimezoneField } from '@web/components/timezone-field'
import { Hint, Input, Label, Select, Textarea } from '@web/components/ui/input'
import { Skeleton } from '@web/components/ui/misc'
import { Pill } from '@web/components/ui/pill'
import { Spinner } from '@web/components/ui/spinner'
import { Switch } from '@web/components/ui/switch'
import { api, humanError } from '@web/lib/api'
import { keys, useAgentAvatars, useBrains, useConnectorToggle, useConnectors, useMachine, useMatrixAccounts, useProfile, useSetup } from '@web/lib/queries'
import { agentName, browserTimezone, cn } from '@web/lib/utils'
import { markReturnToSetup } from '@web/lib/return-to-setup'
import { useChangeGlow, useLiveField, type FlushRegistry } from './live-field'

/** Save part of an assistant and put the result everywhere it shows. Counts saves in flight. */
function usePatch(agentId: string, onBusy: (delta: number) => void) {
  const qc = useQueryClient()
  return async (input: UpdateAgentInput) => {
    onBusy(1)
    try {
      const updated = await api.updateAgent(agentId, input)
      qc.setQueryData(keys.agent(agentId), updated)
      qc.setQueryData(keys.agents, (list: Agent[] | undefined) => list?.map((a) => (a.id === agentId ? updated.agent : a)))
      if (input.avatar !== undefined) void qc.invalidateQueries({ queryKey: keys.avatars(agentId) })
      if (input.matrixBotId !== undefined) void qc.invalidateQueries({ queryKey: keys.matrixAccounts })
      return updated
    } catch (e) {
      toast.error(humanError(e))
      throw e
    } finally {
      onBusy(-1)
    }
  }
}

const glowRing = 'ring-2 ring-brand/45 ring-offset-2 ring-offset-background'

export function ProfilePanel({
  agent,
  detail,
  firstRun,
  registry,
  nameRef,
  inSheet,
  className,
}: {
  agent: Agent
  detail: AgentDetail | undefined
  /** the owner's first assistant: also asks for their name and timezone */
  firstRun: boolean
  registry: FlushRegistry
  nameRef?: RefObject<HTMLInputElement | null>
  /** shown in the phone sheet, which has its own title */
  inSheet?: boolean
  className?: string
}) {
  const [busy, setBusy] = useState(0)
  const [saved, setSaved] = useState(false)
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onBusy = (d: number) => {
    setBusy((b) => b + d)
    if (d < 0) {
      setSaved(true)
      if (savedTimer.current) clearTimeout(savedTimer.current)
      savedTimer.current = setTimeout(() => setSaved(false), 2000)
    }
  }
  const patch = usePatch(agent.id, onBusy)
  const display = agentName(agent)

  return (
    <div className={cn('space-y-7 px-4 pt-4 pb-6 sm:px-5', inSheet && 'pt-1', className)}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {inSheet ? null : <h2 className="text-[15px] font-semibold tracking-tight">Profile</h2>}
          <p className="mt-0.5 text-[13px] leading-snug text-muted-foreground">Edit anything here, or just say it in the chat.</p>
        </div>
        <span className="flex h-6 items-center gap-1.5 text-[12px] text-subtle-foreground" aria-live="polite">
          {busy > 0 ? (
            <>
              <Spinner className="size-3" /> Saving
            </>
          ) : saved ? (
            <>
              <Check className="size-3.5 text-success" strokeWidth={2.5} /> Saved
            </>
          ) : null}
        </span>
      </div>

      {firstRun ? <YouFields registry={registry} /> : null}

      <Identity agent={agent} patch={patch} registry={registry} nameRef={nameRef} />

      <Group label="Brain">
        <BrainField agent={agent} patch={patch} />
      </Group>

      <Group label="Personality & instructions">
        <InstructionsField agent={agent} detail={detail} patch={patch} registry={registry} />
      </Group>

      <Group label={`What ${agent.name.trim() || 'they'} can use`}>
        <ConnectorsField agent={agent} patch={patch} />
      </Group>

      <Group label="Chat on Matrix">
        <MatrixField agent={agent} patch={patch} name={display} />
      </Group>
    </div>
  )
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-[12px] font-medium text-subtle-foreground">{label}</h3>
      {children}
    </section>
  )
}

type Patch = (input: UpdateAgentInput) => Promise<AgentDetail>

// --- you (first run) -----------------------------------------------------------------------------

function YouFields({ registry }: { registry: FlushRegistry }) {
  const profile = useProfile()
  if (profile.isLoading) return <Skeleton className="h-24 rounded-2xl" />
  return <YouForm profile={profile.data ?? null} registry={registry} />
}

function YouForm({ profile, registry }: { profile: OwnerProfile | null; registry: FlushRegistry }) {
  const qc = useQueryClient()
  const setup = useSetup()
  // the server's zone (createDraft saved the browser's; the assistant may change it): never a stale copy
  const [picked, setPicked] = useState<string | null>(null)
  const shownTz = picked ?? profile?.timezone ?? setup.data?.timezone ?? browserTimezone()
  const fail = (e: unknown) => {
    toast.error(humanError(e))
    throw e
  }
  // each field saves alone, so a name edit never puts back a timezone the assistant changed
  const saveName = async (name: string) => {
    const p = await api.putProfile({ name }).catch(fail)
    qc.setQueryData(keys.profile, p)
    qc.setQueryData(keys.setup, (s: SetupState | undefined) => (s ? { ...s, owner: p, timezone: p.timezone } : s))
  }
  const saveTimezone = async (timezone: string) => {
    setPicked(timezone)
    try {
      const r = await api.putTimezone(timezone).catch(fail)
      qc.setQueryData(keys.profile, (p: OwnerProfile | null | undefined) => (p ? { ...p, timezone: r.timezone } : p))
      qc.setQueryData(keys.setup, (s: SetupState | undefined) => (s ? { ...s, timezone: r.timezone, owner: s.owner && { ...s.owner, timezone: r.timezone } } : s))
    } finally {
      setPicked(null)
    }
  }
  const name = useLiveField(profile?.name ?? '', (v) => saveName(v.trim()), {
    valid: (v) => v.trim().length > 0,
    registry,
  })
  return (
    <div className="rounded-2xl border bg-card p-3.5 shadow-soft">
      <Label htmlFor="setup-you">What should your assistant call you?</Label>
      <Input
        id="setup-you"
        value={name.value}
        onChange={(e) => name.onChange(e.target.value)}
        onFocus={name.onFocus}
        onBlur={name.onBlur}
        placeholder="Your name"
        autoComplete="given-name"
        maxLength={60}
        className={cn('transition-shadow', name.flash && glowRing)}
      />
      <TimezoneField
        value={shownTz}
        onChange={(v) => void saveTimezone(v).catch(() => {})}
        subtle
        className="mt-2.5"
      />
    </div>
  )
}

// --- picture, name, description ------------------------------------------------------------------

function Identity({
  agent,
  patch,
  registry,
  nameRef,
}: {
  agent: Agent
  patch: Patch
  registry: FlushRegistry
  nameRef?: RefObject<HTMLInputElement | null>
}) {
  const mineAvatar = useRef<string | null | undefined>(undefined)
  const avatarGlow = useChangeGlow(agent.avatar, mineAvatar)
  const avatars = useAgentAvatars(agent.id)
  const name = useLiveField(agent.name, (v) => patch({ name: v.trim() }), { valid: (v) => v.trim().length > 0, registry })
  const desc = useLiveField(agent.description, (v) => patch({ description: v.trim() }), { registry })
  const setAvatar = (v: string | null) => {
    mineAvatar.current = undefined
    void patch({ avatar: v })
      .then((d) => {
        mineAvatar.current = d.agent.avatar
      })
      .catch(() => {})
  }
  const options = avatars.data ?? []
  return (
    <div>
      <div className="flex items-start gap-4">
        <div className={cn('rounded-full transition-shadow duration-500', avatarGlow && glowRing)}>
          <AvatarPicker name={agent.name} value={agent.avatar} onChange={setAvatar} size={64} />
        </div>
        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <Label htmlFor="setup-name">Name</Label>
            <Input
              id="setup-name"
              ref={nameRef}
              value={name.value}
              onChange={(e) => name.onChange(e.target.value)}
              onFocus={name.onFocus}
              onBlur={name.onBlur}
              placeholder="Not picked yet"
              autoComplete="off"
              maxLength={40}
              className={cn('transition-shadow duration-500', name.flash && glowRing)}
            />
          </div>
          <div>
            <Label htmlFor="setup-desc">What they’re for</Label>
            <Input
              id="setup-desc"
              value={desc.value}
              onChange={(e) => desc.onChange(e.target.value)}
              onFocus={desc.onFocus}
              onBlur={desc.onBlur}
              placeholder="e.g. Keeps my week on track"
              maxLength={120}
              className={cn('transition-shadow duration-500', desc.flash && glowRing)}
            />
          </div>
        </div>
      </div>
      {options.length > 1 || options.some((o) => o.kind === 'drawn') ? (
        <div className="mt-3">
          <p className="mb-1.5 text-[12px] text-subtle-foreground">Pictures so far</p>
          <div className="flex flex-wrap gap-2">
            {options.map((o) => (
              <button
                key={o.url}
                type="button"
                onClick={() => !o.current && setAvatar(o.url)}
                aria-pressed={o.current}
                aria-label={o.kind === 'drawn' ? 'Use this drawing' : 'Use this picture'}
                title={o.kind === 'drawn' ? `Drawn by ${agentName(agent)}` : 'Uploaded'}
                className={cn(
                  'size-10 overflow-hidden rounded-full ring-1 ring-border transition-all outline-none focus-visible:ring-[3px] focus-visible:ring-ring',
                  o.current ? 'ring-2 ring-foreground ring-offset-2 ring-offset-background' : 'opacity-80 hover:opacity-100',
                )}
              >
                <img src={o.url} alt="" className="size-full object-cover" />
              </button>
            ))}
          </div>
        </div>
      ) : (
        <Hint className="mt-2.5 text-[12.5px]">Upload a picture, or ask them to draw one.</Hint>
      )}
    </div>
  )
}

// --- brain ---------------------------------------------------------------------------------------

function BrainField({ agent, patch }: { agent: Agent; patch: Patch }) {
  const brains = useBrains()
  if (!brains.data) return <Skeleton className="h-28 rounded-2xl" />
  const brain = brains.data.find((b) => b.id === agent.brain)
  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-2 gap-2">
        {brains.data.map((b) => {
          const selected = b.id === agent.brain
          const st = brainState(b)
          return (
            <button
              key={b.id}
              type="button"
              aria-pressed={selected}
              onClick={() => !selected && void patch({ brain: b.id, model: b.defaultModel }).catch(() => {})}
              className={cn(
                'flex min-w-0 items-center gap-2.5 rounded-2xl border bg-card p-2.5 text-left shadow-soft transition-all outline-none focus-visible:ring-[3px] focus-visible:ring-ring',
                selected ? 'border-foreground/70 ring-1 ring-foreground/70' : 'hover:border-border-strong',
              )}
            >
              <BrainMark id={b.id} className="size-8 rounded-lg [&_svg]:size-4" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium">{b.name}</span>
                <span className={cn('block truncate text-[11.5px]', st.tone === 'success' || b.state === 'waiting' ? 'text-muted-foreground' : 'text-warning-foreground')}>
                  {b.state === 'waiting' ? 'Waiting' : st.label}
                </span>
              </span>
            </button>
          )
        })}
      </div>
      {brain ? (
        <Select
          aria-label="Model"
          value={agent.model}
          onChange={(e) => void patch({ model: e.target.value }).catch(() => {})}
          className="h-10 text-[14px] sm:text-[14px]"
        >
          {brain.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
          {!brain.models.some((m) => m.id === agent.model) ? <option value={agent.model}>{agent.model}</option> : null}
        </Select>
      ) : null}
      {brain && brain.state !== 'ready' && brain.state !== 'rate_limited' ? (
        <p className="text-[12.5px] leading-snug text-muted-foreground">
          {brain.state === 'waiting' ? 'Waiting for the computer to be ready.' : `${brain.name} isn’t ready yet.`}{' '}
          {brain.state === 'waiting' ? null : (
            <Link to="/settings" hash="brains" onClick={() => markReturnToSetup(agent.id)} className="font-medium underline underline-offset-2">
              {brain.state === 'signed_out' ? 'Sign in' : 'See why'}
            </Link>
          )}
        </p>
      ) : null}
    </div>
  )
}

// --- instructions --------------------------------------------------------------------------------

function InstructionsField({
  agent,
  detail,
  patch,
  registry,
}: {
  agent: Agent
  detail: AgentDetail | undefined
  patch: Patch
  registry: FlushRegistry
}) {
  const [open, setOpen] = useState(false)
  if (!detail) return <Skeleton className="h-20 rounded-2xl" />
  return <InstructionsEditor key={agent.id} text={detail.instructions} open={open} setOpen={setOpen} patch={patch} registry={registry} />
}

function InstructionsEditor({
  text,
  open,
  setOpen,
  patch,
  registry,
}: {
  text: string
  open: boolean
  setOpen: (o: boolean) => void
  patch: Patch
  registry: FlushRegistry
}) {
  const field = useLiveField(text, (v) => patch({ instructions: v }), { delay: 1200, valid: (v) => v.trim().length > 0, registry })
  const preview = field.value
    .replace(/^#.*$/gm, '')
    .replace(/[*_`>-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return (
    <div className={cn('rounded-2xl border bg-card shadow-soft transition-shadow duration-500', field.flash && glowRing)}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-start gap-2 rounded-2xl px-3.5 py-3 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        <span className={cn('min-w-0 flex-1 text-[13px] leading-snug text-muted-foreground', !open && 'line-clamp-3')}>
          {open ? 'How they talk and what they look after. Markdown is fine.' : preview || 'Nothing yet.'}
        </span>
        <ChevronDown className={cn('mt-0.5 size-4 shrink-0 text-subtle-foreground transition-transform', open && 'rotate-180')} />
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
            className="overflow-hidden"
          >
            <div className="px-2 pb-2">
              <Textarea
                aria-label="Instructions"
                value={field.value}
                onChange={(e) => field.onChange(e.target.value)}
                onFocus={field.onFocus}
                onBlur={field.onBlur}
                maxLength={20_000}
                className="min-h-72 border-transparent bg-muted/50 font-mono text-[13px] leading-relaxed shadow-none sm:text-[13px]"
                spellCheck
              />
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

// --- connectors ----------------------------------------------------------------------------------

/**
 * Quick toggles build on each other: every save sends the whole list as you've set it so far, one
 * save at a time, so a second switch flipped before the first save returns never undoes it.
 */
function useConnectorToggles(agent: Agent, patch: Patch) {
  const [wanted, setWanted] = useState<string[] | null>(null)
  const latest = useRef<string[] | null>(null)
  const chain = useRef<Promise<unknown>>(Promise.resolve())
  const toggle = (id: string, on: boolean) => {
    const base = latest.current ?? agent.connectors
    const next = on ? [...new Set([...base, id])] : base.filter((x) => x !== id)
    latest.current = next
    setWanted(next)
    chain.current = chain.current
      .then(() => patch({ connectors: next }))
      .then(
        () => {
          // the last one in: the server's list is the truth again
          if (latest.current === next) {
            latest.current = null
            setWanted(null)
          }
        },
        () => {
          latest.current = null
          setWanted(null)
        },
      )
  }
  return { current: wanted ?? agent.connectors, toggle }
}

function ConnectorsField({ agent, patch }: { agent: Agent; patch: Patch }) {
  const machine = useMachine()
  const connectors = useConnectors()
  const toggles = useConnectorToggles(agent, patch)
  const turnOn = useConnectorToggle()
  if (!connectors.data) return <Skeleton className="h-32 rounded-2xl" />
  // what's on, and what was found on igor's machine: switching one of those on here turns it on altogether
  const list = connectors.data.filter((c) => c.state !== 'disabled' || c.found)
  const set = async (c: ConnectorInfo, on: boolean) => {
    if (on && c.state === 'disabled') {
      try {
        await turnOn.mutateAsync({ id: c.id, enabled: true })
      } catch (e) {
        toast.error(humanError(e))
        return
      }
    }
    toggles.toggle(c.id, on)
  }
  const name = agent.name.trim() || 'them'
  return (
    <div>
      {list.length === 0 ? (
        <p className="rounded-2xl border border-dashed px-3.5 py-3 text-[13px] text-muted-foreground">Nothing is connected yet.</p>
      ) : (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-soft">
          {list.map((c) => {
            const on = toggles.current.includes(c.id)
            return (
              <li key={c.id} className="flex items-center gap-3 px-3.5 py-2.5">
                <ConnectorIcon name={c.icon} className="size-[17px] shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium">{c.name}</span>
                  {c.state === 'disabled' ? (
                    <span className="block truncate text-[12px] text-muted-foreground">Found on {machine}</span>
                  ) : c.state !== 'ready' ? (
                    <Link to="/connectors/$id" params={{ id: c.id }} onClick={() => markReturnToSetup(agent.id)} className="block truncate text-[12px] text-warning-foreground hover:underline">
                      Needs setting up
                    </Link>
                  ) : null}
                </span>
                <Switch
                  checked={on && c.state !== 'disabled'}
                  disabled={turnOn.isPending && turnOn.variables?.id === c.id}
                  onCheckedChange={(v) => void set(c, v)}
                  aria-label={`Let ${name} use ${c.name}`}
                />
              </li>
            )
          })}
        </ul>
      )}
      <Link
        to="/connectors"
        onClick={() => markReturnToSetup(agent.id)}
        className="mt-2 inline-flex items-center gap-1 rounded text-[12.5px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        <Plus className="size-3.5" /> {list.length ? 'Connect something else' : 'Connect mail, chats and more'}
      </Link>
    </div>
  )
}

// --- matrix --------------------------------------------------------------------------------------

function MatrixField({ agent, patch, name }: { agent: Agent; patch: Patch; name: string }) {
  const accounts = useMatrixAccounts()
  if (accounts.isLoading) return <Skeleton className="h-16 rounded-2xl" />
  const list = accounts.data ?? []
  const current = list.find((a) => a.agentId === agent.id) ?? null
  if (list.length === 0)
    return (
      <div className="flex items-start gap-3 rounded-2xl border border-dashed px-3.5 py-3">
        <MessageSquare className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
        <p className="text-[13px] leading-snug text-muted-foreground">
          Talk to {name} from Element, Beeper or any Matrix app.{' '}
          <Link to="/settings" hash="matrix" onClick={() => markReturnToSetup(agent.id)} className="font-medium text-foreground underline underline-offset-2">
            Add a Matrix account
          </Link>
        </p>
      </div>
    )
  return (
    <div>
      <Select
        aria-label="Matrix account"
        value={current?.id ?? ''}
        onChange={(e) => void patch({ matrixBotId: e.target.value || null }).catch(() => {})}
        className="h-10 text-[14px] sm:text-[14px]"
      >
        <option value="">Not on Matrix</option>
        {list.map((a) => (
          <option key={a.id} value={a.id} disabled={!!a.agentId && a.agentId !== agent.id}>
            {a.userId}
            {a.agentId && a.agentId !== agent.id ? ` (${a.inUseBy ?? 'in use'})` : ''}
          </option>
        ))}
      </Select>
      <Hint className="text-[12.5px]">
        {current ? (agent.setup ? 'Goes live once you tap Done.' : (current.detail ?? 'Same conversation as here.')) : 'Same conversation as here, from any Matrix app.'}
      </Hint>
      {current?.state === 'error' && current.detail ? (
        <Pill tone="danger" dot className="mt-1.5">
          {current.detail}
        </Pill>
      ) : null}
    </div>
  )
}
