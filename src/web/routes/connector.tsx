import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { AlertTriangle, ArrowLeft, Banknote, Download, Eye, Info, PencilLine, Plug, RefreshCw, Send, Trash2 } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Agent, ConnectorDetail, ConnectorInfo, ConnectorSettingField, ConnectorTool, ToolEffect, ToolPolicy } from '@shared/types'
import { draftFromTransport, draftSignature, TestResultView, tidyDraft, TransportEditor, transportFromDraft, useConnectionTest, type TransportDraft } from '@web/components/connector-editor'
import { ConnectorIcon } from '@web/components/icons'
import { PageHeader } from '@web/components/shell/app-shell'
import { connectorTone } from '@web/components/status'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button, buttonVariants } from '@web/components/ui/button'
import { CopyButton } from '@web/components/ui/copy-button'
import { Confirm } from '@web/components/ui/dialog'
import { Hint, Input, Label, Select, Textarea } from '@web/components/ui/input'
import { Empty, Section, Skeleton } from '@web/components/ui/misc'
import { Pill } from '@web/components/ui/pill'
import { Spinner } from '@web/components/ui/spinner'
import { Switch } from '@web/components/ui/switch'
import { api, humanError } from '@web/lib/api'
import { keys, removingConnectors, storeConnector, useAgents, useConnector, useConnectorConnect, useConnectorInstall, useConnectorToggle, useMachine } from '@web/lib/queries'
import { useUnsaved } from '@web/lib/unsaved'
import { cn } from '@web/lib/utils'

export function ConnectorPage() {
  const { id } = useParams({ from: '/shell/connectors/$id' })
  const q = useConnector(id)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader>
        <Link to="/connectors" aria-label="Back to Connectors" className={buttonVariants({ variant: 'quiet', size: 'icon-sm' })}>
          <ArrowLeft />
        </Link>
        <h1 className="truncate text-[15px] font-semibold tracking-tight">
          <Link to="/connectors" className="text-muted-foreground transition-colors hover:text-foreground max-sm:hidden">
            Connectors
          </Link>
          <span className="text-subtle-foreground max-sm:hidden"> / </span>
          {q.data?.name ?? 'Connector'}
        </h1>
      </PageHeader>
      {q.data ? (
        // keep showing what we have if a background refresh fails (e.g. right after removing it)
        <ConnectorView key={q.data.id} c={q.data} />
      ) : q.isLoading ? (
        <div className="mx-auto w-full max-w-[680px] space-y-4 px-4 pt-6 sm:px-6 sm:pt-8">
          <Skeleton className="h-24 rounded-2xl" />
          <Skeleton className="h-48 rounded-2xl" />
        </div>
      ) : q.error ? (
        <Empty title="Couldn't load this connector" className="pt-24">
          {humanError(q.error)}{' '}
          <Link to="/connectors" className="underline underline-offset-2">
            Back to Connectors
          </Link>
        </Empty>
      ) : null}
    </div>
  )
}

function ConnectorView({ c }: { c: ConnectorDetail }) {
  const machine = useMachine()
  const qc = useQueryClient()
  const toggle = useConnectorToggle()
  const [checking, setChecking] = useState(false)
  const st = connectorTone(c)
  const enabled = c.state !== 'disabled'

  const check = async () => {
    setChecking(true)
    try {
      const info = await api.checkConnector(c.id)
      storeConnector(qc, info)
      void qc.invalidateQueries({ queryKey: keys.connector(c.id) })
      if (info.state === 'ready') toast.success(`${info.name} is working.`)
      else toast(info.stateDetail ?? `${info.name} still isn't ready.`)
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
      <div className="mx-auto w-full max-w-[680px] px-4 pb-24 sm:px-6">
        <header className="pt-3 pb-5 sm:pt-8">
          <div className="flex items-start gap-3.5">
            <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-muted text-foreground/80">
              <ConnectorIcon name={c.icon} className="size-6" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-[22px] leading-tight font-semibold tracking-[-0.02em] break-words">{c.name}</h2>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                <Pill tone={st.tone} dot pulse={c.state === 'starting'}>
                  {st.label}
                </Pill>
                {c.custom ? <Pill className="h-5 px-2 text-[11px]">Added by you</Pill> : null}
                {c.toolCount > 0 && enabled ? <span className="text-[12px] text-subtle-foreground">{c.toolCount} tools</span> : null}
              </div>
            </div>
            <Switch
              checked={enabled}
              disabled={toggle.isPending}
              onCheckedChange={(v) => toggle.mutate({ id: c.id, enabled: v })}
              aria-label={enabled ? `Turn off ${c.name}` : `Turn on ${c.name}`}
              className="mt-1"
            />
          </div>
          {c.description ? <p className="mt-3 text-[14.5px] leading-snug text-muted-foreground">{c.description}</p> : null}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={check} loading={checking} disabled={!enabled}>
              {checking ? null : <RefreshCw />} Check again
            </Button>
            {!enabled ? (
              <span className="text-[13px] text-muted-foreground">
                {c.found ? `It’s on ${machine} and signed in. Turn it on to let your assistants use it.` : 'Off for every assistant. Turn it on to see what it needs.'}
              </span>
            ) : null}
          </div>
          <InstallNotice c={c} className="mt-4" />
          <ConnectNotice c={c} className="mt-4" />
          <StatusNotice c={c} className="mt-4" />
        </header>

        <div className="divide-y border-t">
          {c.settings.length > 0 && !c.custom ? <SettingsSection c={c} /> : null}
          {c.custom && c.transport ? <ConnectionSection c={c} /> : null}
          <AccessSection c={c} />
          <ToolsSection c={c} />
          {c.custom ? <DangerSection c={c} /> : null}
        </div>
      </div>
    </div>
  )
}

/** Connectors whose open-source helper is downloaded on setup: the Set up button, then its progress. */
function InstallNotice({ c, className }: { c: ConnectorDetail; className?: string }) {
  const setUp = useConnectorInstall()
  const i = c.install
  if (!c.installable || !i || i.state === 'installed') return null
  const busy = i.state === 'installing' || setUp.isPending
  const failed = i.state === 'failed' && !busy
  const start = () => setUp.mutate(c.id, { onError: (e) => toast.error(humanError(e)) })
  const tone = failed ? 'bg-destructive-soft text-destructive' : busy ? 'bg-brand-soft text-brand' : 'bg-warning-soft text-warning-foreground'
  return (
    <div role="status" aria-live="polite" className={cn('rounded-xl px-3.5 py-3 text-[13.5px] leading-snug', tone, className)}>
      <div className="flex items-start gap-2.5">
        {busy ? <Spinner className="mt-0.5 size-4 shrink-0" /> : failed ? <AlertTriangle className="mt-0.5 size-4 shrink-0" /> : <Download className="mt-0.5 size-4 shrink-0" />}
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium break-words">{busy ? `Setting up ${c.name}…` : failed ? "Setting up didn't finish" : `${c.name} needs a one-time download`}</p>
          {busy ? (
            <p className="opacity-90">{i.step ?? 'Starting'}. This can take a few minutes, and you can leave this page meanwhile.</p>
          ) : failed && i.error ? (
            <p className="break-words opacity-90">{i.error}</p>
          ) : null}
          {!busy && c.setupHint ? <SetupHint text={c.setupHint} /> : null}
        </div>
      </div>
      {busy ? null : (
        <div className="mt-3 pl-6.5">
          <Button size="sm" onClick={start}>
            <Download /> {failed ? 'Try again' : 'Set up'}
          </Button>
        </div>
      )}
    </div>
  )
}

/** An app that asks its person whether igor may come in: the Connect button, then the wait for the answer. */
function ConnectNotice({ c, className }: { c: ConnectorDetail; className?: string }) {
  const machine = useMachine()
  const connect = useConnectorConnect()
  if (!c.connect || c.state === 'disabled') return null
  const waiting = c.connect.state === 'waiting'
  const failed = !waiting && !!c.connect.error
  const go = (cancel = false) => connect.mutate({ id: c.id, cancel }, { onError: (e) => toast.error(humanError(e)) })
  const tone = failed ? 'bg-destructive-soft text-destructive' : 'bg-brand-soft text-brand'
  return (
    <div role="status" aria-live="polite" className={cn('rounded-xl px-3.5 py-3 text-[13.5px] leading-snug', tone, className)}>
      <div className="flex items-start gap-2.5">
        {waiting ? <Spinner className="mt-0.5 size-4 shrink-0" /> : failed ? <AlertTriangle className="mt-0.5 size-4 shrink-0" /> : <Plug className="mt-0.5 size-4 shrink-0" />}
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium break-words">{waiting ? `Waiting for your OK in ${c.name}…` : failed ? c.connect.error : c.stateDetail}</p>
          {waiting ? (
            <p className="opacity-90">
              {c.name} asks you on {machine} if igor may connect.
            </p>
          ) : failed ? null : (
            <p className="opacity-90">
              Press Connect, then allow igor in {c.name} on {machine}.
            </p>
          )}
        </div>
      </div>
      <div className="mt-3 pl-6.5">
        {waiting ? (
          <Button size="sm" variant="outline" onClick={() => go(true)} disabled={connect.isPending}>
            Cancel
          </Button>
        ) : (
          <Button size="sm" onClick={() => go()} loading={connect.isPending}>
            {connect.isPending ? null : <Plug />} Connect
          </Button>
        )}
      </div>
    </div>
  )
}

/** What to do, with its addresses to click and its `commands` to copy */
function SetupHint({ text }: { text: string }) {
  return (
    <p className="break-words whitespace-pre-line opacity-90">
      {text.split(/(`[^`]+`|https?:\/\/[^\s`]*[^\s`.,;:)])/).map((part, i) =>
        part.startsWith('`') ? (
          <span key={i} className="inline-flex max-w-full items-center rounded-md bg-background/60 pl-1.5 align-middle">
            <code className="min-w-0 text-[12.5px] break-words">{part.slice(1, -1)}</code>
            <CopyButton text={part.slice(1, -1)} what="command" />
          </span>
        ) : /^https?:/.test(part) ? (
          <a key={i} href={part} target="_blank" rel="noopener" className="underline underline-offset-2">
            {part.replace(/^https?:\/\//, '')}
          </a>
        ) : (
          part
        ),
      )}
    </p>
  )
}

function StatusNotice({ c, className }: { c: ConnectorDetail; className?: string }) {
  if (c.state === 'ready' || c.state === 'disabled') return null
  // the setup notice above says what's needed until the download is done
  if (c.installable && c.install && c.install.state !== 'installed') return null
  // the notice above has the way in
  if (c.connect) return null
  if (!c.stateDetail && !c.setupHint) return null
  const tone = c.state === 'error' ? 'bg-destructive-soft text-destructive' : c.state === 'starting' ? 'bg-brand-soft text-brand' : 'bg-warning-soft text-warning-foreground'
  return (
    <div role="status" className={cn('flex items-start gap-2.5 rounded-xl px-3.5 py-3 text-[13.5px] leading-snug', tone, className)}>
      {c.state === 'starting' ? <Info className="mt-0.5 size-4 shrink-0" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0" />}
      <div className="min-w-0 space-y-1">
        {c.stateDetail ? <p className="font-medium break-words">{c.stateDetail}</p> : null}
        {c.setupHint ? <SetupHint text={c.setupHint} /> : null}
      </div>
    </div>
  )
}

// ── Settings (built-ins) ──────────────────────────────────────────────────────────────────────

interface SettingsDraft {
  values: Record<string, string>
  cleared: Set<string>
}

const settingsDraft = (fields: ConnectorSettingField[]): SettingsDraft => ({
  values: Object.fromEntries(fields.map((f) => [f.key, f.kind === 'secret' ? '' : (f.value ?? '')])),
  cleared: new Set(),
})

function SettingsSection({ c }: { c: ConnectorDetail }) {
  const machine = useMachine()
  const qc = useQueryClient()
  const fieldsSig = JSON.stringify(c.settings)
  const initial = useMemo(() => settingsDraft(c.settings), [fieldsSig]) // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  useEffect(() => setDraft(initial), [initial])

  const changes = useMemo(() => {
    const out: Record<string, string | null> = {}
    for (const f of c.settings) {
      const v = draft.values[f.key] ?? ''
      if (f.kind === 'secret') {
        if (v !== '') out[f.key] = v
        else if (draft.cleared.has(f.key)) out[f.key] = ''
      } else if (v !== (f.value ?? '')) out[f.key] = v
    }
    return out
  }, [draft, c.settings])
  const dirty = Object.keys(changes).length > 0
  useUnsaved(dirty)

  const setValue = (key: string, v: string) => setDraft((d) => ({ ...d, values: { ...d.values, [key]: v } }))
  const setCleared = (key: string, on: boolean) =>
    setDraft((d) => {
      const cleared = new Set(d.cleared)
      if (on) cleared.add(key)
      else cleared.delete(key)
      return { values: { ...d.values, [key]: '' }, cleared }
    })

  const save = async () => {
    setSaving(true)
    try {
      const updated = await api.saveConnectorSettings(c.id, changes)
      storeConnector(qc, updated)
      setDraft(settingsDraft(updated.settings))
      if (updated.state === 'ready') toast.success(`Saved. ${updated.name} is working.`)
      else if (updated.state === 'disabled') toast.success('Saved.')
      else toast(`Saved, but ${updated.name} isn't ready yet.`, { description: updated.stateDetail ?? undefined })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Section className="first:pt-6" title="Settings" description={`What igor needs to connect. Passwords stay on ${machine} and are never shown again.`}>
      <form
        className="space-y-4 rounded-2xl border bg-card p-4 shadow-soft sm:p-5"
        onSubmit={(e) => {
          e.preventDefault()
          if (dirty) void save()
        }}
      >
        {c.settings.map((f) => (
          <SettingField key={f.key} field={f} value={draft.values[f.key] ?? ''} cleared={draft.cleared.has(f.key)} onChange={(v) => setValue(f.key, v)} onClear={(on) => setCleared(f.key, on)} />
        ))}
        <div className="flex items-center justify-end gap-2 pt-1">
          {dirty ? (
            <Button variant="ghost" size="sm" onClick={() => setDraft(initial)} disabled={saving}>
              Discard
            </Button>
          ) : null}
          <Button type="submit" size="sm" loading={saving} disabled={!dirty}>
            Save
          </Button>
        </div>
      </form>
    </Section>
  )
}

function SettingField({
  field: f,
  value,
  cleared,
  onChange,
  onClear,
}: {
  field: ConnectorSettingField
  value: string
  cleared: boolean
  onChange: (v: string) => void
  onClear: (on: boolean) => void
}) {
  const id = `setting-${f.key}`
  const hintId = f.help ? `${id}-hint` : undefined
  const common = { id, value, 'aria-describedby': hintId, onChange: (e: { target: { value: string } }) => onChange(e.target.value) }
  return (
    <div>
      <div className="flex items-baseline gap-2">
        <Label htmlFor={id} className="min-w-0 flex-1">
          {f.label}
          {!f.required ? <span className="ml-1.5 font-normal text-subtle-foreground">optional</span> : null}
        </Label>
        {f.kind === 'secret' && f.isSet ? (
          <button
            type="button"
            onClick={() => onClear(!cleared)}
            className="mb-1.5 rounded-md text-[12.5px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
          >
            {cleared ? 'Undo' : 'Clear'}
          </button>
        ) : null}
      </div>
      {f.kind === 'multiline' ? (
        <Textarea {...common} placeholder={f.placeholder} spellCheck={false} className="min-h-28 font-mono text-[13px] leading-snug sm:text-[13px]" />
      ) : f.kind === 'secret' ? (
        <Input
          {...common}
          type="password"
          autoComplete="new-password"
          disabled={cleared}
          placeholder={cleared ? 'Will be removed when you save' : f.isSet ? 'Saved — leave empty to keep' : (f.placeholder ?? '')}
        />
      ) : (
        <Input
          {...common}
          inputMode={f.kind === 'number' ? 'numeric' : undefined}
          pattern={f.kind === 'number' ? '[0-9]*' : undefined}
          placeholder={f.placeholder}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
      )}
      {f.help ? <Hint id={hintId}>{f.help}</Hint> : null}
    </div>
  )
}

// ── Connection (connectors you added) ─────────────────────────────────────────────────────────

function ConnectionSection({ c }: { c: ConnectorDetail }) {
  const qc = useQueryClient()
  const serverSig = JSON.stringify([c.name, c.description, c.transport])
  const initial = useMemo(
    () => ({ name: c.name, description: c.description, transport: draftFromTransport(c.transport) }),
    [serverSig], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const [name, setName] = useState(initial.name)
  const [description, setDescription] = useState(initial.description)
  const [draft, setDraft] = useState<TransportDraft>(initial.transport)
  const [saving, setSaving] = useState(false)
  const test = useConnectionTest()
  useEffect(() => {
    setName(initial.name)
    setDescription(initial.description)
    setDraft(initial.transport)
  }, [initial])

  const { transport, error } = transportFromDraft(draft)
  // a setup block we can't use is already explained under Command
  const shownError = error && !tidyDraft(draft).error ? error : null
  const sig = draftSignature(draft)
  const transportDirty = sig !== draftSignature(initial.transport)
  const dirty = transportDirty || name.trim() !== initial.name || description.trim() !== initial.description
  useUnsaved(dirty)
  const result = test.resultFor(sig)

  const save = async () => {
    if (!transport || !name.trim()) return
    setSaving(true)
    try {
      const updated = await api.updateConnector(c.id, {
        ...(name.trim() !== initial.name ? { name: name.trim() } : {}),
        ...(description.trim() !== initial.description ? { description: description.trim() } : {}),
        ...(transportDirty ? { transport } : {}),
      })
      storeConnector(qc, updated)
      // typed secrets are saved now: show them as "saved" again (the server copy may look unchanged)
      setName(updated.name)
      setDescription(updated.description)
      setDraft(draftFromTransport(updated.transport))
      if (updated.state === 'ready' || updated.state === 'disabled' || !transportDirty) toast.success('Saved.')
      else toast(`Saved, but ${updated.name} can't connect yet.`, { description: updated.stateDetail ?? undefined })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Section className="first:pt-6" title="Connection" description="How igor starts it. Hidden values stay saved unless you type new ones.">
      <div className="space-y-4 rounded-2xl border bg-card p-4 shadow-soft sm:p-5">
        <div>
          <Label htmlFor="conn-name">Name</Label>
          <Input id="conn-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} />
          {!name.trim() ? <Hint className="text-destructive">Give it a name.</Hint> : null}
        </div>
        <div>
          <Label htmlFor="conn-desc">
            What it's for <span className="font-normal text-subtle-foreground">optional</span>
          </Label>
          <Textarea id="conn-desc" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} rows={2} className="min-h-0" />
        </div>
        <TransportEditor value={draft} onChange={setDraft} />
        {shownError && transportDirty ? <p className="text-[13px] text-destructive">{shownError}</p> : null}
        {result ? <TestResultView result={result} /> : null}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button variant="outline" size="sm" className="mr-auto" loading={test.testing} disabled={!transport} onClick={() => transport && void test.run({ id: c.id, transport }, sig)}>
            Test connection
          </Button>
          {dirty ? (
            <Button variant="ghost" size="sm" onClick={() => (setName(initial.name), setDescription(initial.description), setDraft(initial.transport))} disabled={saving}>
              Discard
            </Button>
          ) : null}
          <Button size="sm" onClick={save} loading={saving} disabled={!dirty || !transport || !name.trim()}>
            Save
          </Button>
        </div>
      </div>
    </Section>
  )
}

// ── Who can use it ────────────────────────────────────────────────────────────────────────────

function AccessSection({ c }: { c: ConnectorDetail }) {
  const qc = useQueryClient()
  const all = useAgents()
  // assistants still being set up pick their connections in their own setup panel
  const agents = { isLoading: all.isLoading, data: all.data?.filter((a) => !a.setup) }
  const [busy, setBusy] = useState<string | null>(null)
  const set = async (a: Agent, on: boolean) => {
    setBusy(a.id)
    const next = on ? [...new Set([...a.connectors, c.id])].sort() : a.connectors.filter((x) => x !== c.id)
    try {
      const updated = await api.updateAgent(a.id, { connectors: next })
      qc.setQueryData(keys.agent(a.id), updated)
      qc.setQueryData(keys.agents, (list: Agent[] | undefined) => list?.map((x) => (x.id === a.id ? updated.agent : x)))
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBusy(null)
    }
  }
  return (
    <Section className="first:pt-6" title="Who can use it" description="Assistants only get the connectors you switch on for them here.">
      {agents.isLoading ? (
        <Skeleton className="h-28 rounded-2xl" />
      ) : !agents.data?.length ? (
        <p className="rounded-xl border border-dashed px-4 py-3 text-[13.5px] text-muted-foreground">No assistants yet.</p>
      ) : (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-soft">
          {agents.data.map((a) => {
            const on = a.connectors.includes(c.id)
            return (
              <li key={a.id} className="flex items-center gap-3 px-4 py-3">
                <AgentAvatar name={a.name} src={a.avatar} size={28} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-medium">{a.name}</span>
                  {a.description ? <span className="block truncate text-[12.5px] text-muted-foreground">{a.description}</span> : null}
                </span>
                <Switch checked={on} disabled={busy === a.id} onCheckedChange={(v) => void set(a, v)} aria-label={`Let ${a.name} use ${c.name}`} />
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
}

// ── Tools ─────────────────────────────────────────────────────────────────────────────────────

const EFFECTS: Record<ToolEffect, { label: string; icon: typeof Eye; className: string }> = {
  read: { label: 'Only reads', icon: Eye, className: 'text-muted-foreground' },
  write: { label: 'Makes changes', icon: PencilLine, className: 'text-muted-foreground' },
  external: { label: 'Acts on your behalf', icon: Send, className: 'text-brand' },
  money: { label: 'Moves money', icon: Banknote, className: 'text-warning-foreground' },
  destructive: { label: 'Deletes things', icon: Trash2, className: 'text-destructive' },
}

// Same words as the assistant's own "Asking before acting" setting, which 'default' defers to.
const POLICIES: { value: ToolPolicy; label: string }[] = [
  { value: 'default', label: 'Assistant’s setting' },
  { value: 'ask', label: 'Always ask first' },
  { value: 'allow', label: 'Never ask' },
  { value: 'off', label: 'Off' },
]

/** a tool that could do real harm, set to run without checking with you */
const risky = (t: ConnectorTool) => t.policy === 'allow' && (t.effect === 'money' || t.effect === 'destructive')

function ToolsSection({ c }: { c: ConnectorDetail }) {
  const qc = useQueryClient()
  const setPolicy = async (tool: ConnectorTool, policy: ToolPolicy) => {
    const key = keys.connector(c.id)
    const before = qc.getQueryData<ConnectorDetail>(key)
    qc.setQueryData<ConnectorDetail>(key, (d) => (d ? { ...d, tools: d.tools.map((t) => (t.name === tool.name ? { ...t, policy } : t)) } : d))
    try {
      storeConnector(qc, await api.setToolPolicy(c.id, tool.name, policy))
    } catch (e) {
      if (before) qc.setQueryData(key, before)
      toast.error(humanError(e))
    }
  }
  return (
    <Section
      className="first:pt-6"
      title="Tools"
      description={
        c.toolsKnown && c.tools.length > 0
          ? 'What assistants can do with it, and when they check with you first. “Assistant’s setting” follows each assistant’s Asking before acting choice; “Always ask first” and “Never ask” apply to every assistant.'
          : undefined
      }
    >
      {!c.toolsKnown ? (
        <p className="rounded-xl border border-dashed px-4 py-3 text-[13.5px] text-muted-foreground">Tools show up once this connects.</p>
      ) : c.tools.length === 0 ? (
        <p className="rounded-xl border border-dashed px-4 py-3 text-[13.5px] text-muted-foreground">It doesn't offer any tools.</p>
      ) : (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-soft">
          {c.tools.map((t) => (
            <ToolRow key={t.name} tool={t} onPolicy={(p) => void setPolicy(t, p)} />
          ))}
        </ul>
      )}
    </Section>
  )
}

function ToolRow({ tool: t, onPolicy }: { tool: ConnectorTool; onPolicy: (p: ToolPolicy) => void }) {
  const [open, setOpen] = useState(false)
  const [clamped, setClamped] = useState(false)
  const warnId = useId()
  const descRef = useRef<HTMLParagraphElement>(null)
  const effect = EFFECTS[t.effect] ?? EFFECTS.write
  const Icon = effect.icon
  const off = t.policy === 'off'

  // Offer "More" only when the two-line clamp actually hides something.
  useLayoutEffect(() => {
    const el = descRef.current
    if (!el || open) return
    const measure = () => setClamped(el.scrollHeight > el.clientHeight + 1)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [open, t.description])

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-3.5 sm:items-start sm:gap-x-4">
      <div className={cn('col-span-2 min-w-0 transition-opacity sm:col-span-1', off && 'opacity-55')}>
        <p className="text-[14px] font-medium break-words">{t.label}</p>
        {t.description ? (
          <p ref={descRef} className={cn('mt-0.5 text-[13px] leading-snug break-words whitespace-pre-line text-muted-foreground', !open && 'line-clamp-2')}>
            {t.description}
          </p>
        ) : null}
      </div>
      <div className={cn('col-span-2 col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 transition-opacity sm:col-span-1 sm:-mt-1', off && 'opacity-55')}>
        <span className={cn('inline-flex items-center gap-1 text-[12px] font-medium whitespace-nowrap', effect.className)}>
          <Icon className="size-3.5" strokeWidth={2} />
          {effect.label}
        </span>
        {clamped || open ? (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="rounded text-[12px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
          >
            {open ? 'Less' : 'More'}
          </button>
        ) : null}
      </div>
      <Select
        aria-label={`When ${t.label} needs your OK`}
        aria-describedby={risky(t) ? `${warnId}` : undefined}
        value={t.policy}
        onChange={(e) => onPolicy(e.target.value as ToolPolicy)}
        className="col-span-2 col-start-1 row-start-3 h-9 w-auto justify-self-start rounded-full pl-3.5 sm:col-span-1 sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:w-[176px] sm:justify-self-auto sm:text-[13px]"
      >
        {POLICIES.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </Select>
      {risky(t) ? (
        <p id={warnId} role="status" className="col-span-2 flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-[12.5px] leading-snug text-warning-foreground sm:row-start-3">
          <AlertTriangle className="mt-px size-3.5 shrink-0" />
          {t.effect === 'money'
            ? 'Assistants will move money with this without checking with you, even ones set to always ask first.'
            : 'Assistants will delete things with this without checking with you, even ones set to always ask first.'}
        </p>
      ) : null}
    </li>
  )
}

// ── Danger zone ───────────────────────────────────────────────────────────────────────────────

function DangerSection({ c }: { c: ConnectorDetail }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [confirm, setConfirm] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const remove = async () => {
    setDeleting(true)
    removingConnectors.add(c.id)
    try {
      await api.deleteConnector(c.id)
      qc.setQueryData(keys.connectors, (list: ConnectorInfo[] | undefined) => list?.filter((x) => x.id !== c.id))
      await navigate({ to: '/connectors', replace: true, ignoreBlocker: true })
      qc.removeQueries({ queryKey: keys.connector(c.id) })
      removingConnectors.delete(c.id)
      void qc.invalidateQueries({ queryKey: keys.connectors })
      void qc.invalidateQueries({ queryKey: keys.agents })
      void qc.invalidateQueries({ queryKey: ['agent'] })
      void qc.invalidateQueries({ queryKey: keys.setup })
      toast(`${c.name} is removed.`)
    } catch (e) {
      removingConnectors.delete(c.id)
      toast.error(humanError(e))
      setDeleting(false)
    }
  }
  return (
    <Section className="first:pt-6" title="Danger zone">
      <div className="flex flex-col gap-3 rounded-2xl border border-destructive/25 p-4 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="text-[14.5px] font-medium">Remove {c.name}</p>
          <p className="text-[13px] text-muted-foreground">Assistants using it lose access. You can add it again later.</p>
        </div>
        <Button variant="destructive-ghost" onClick={() => setConfirm(true)}>
          <Trash2 /> Remove connector
        </Button>
      </div>
      <Confirm
        open={confirm}
        onOpenChange={setConfirm}
        title={`Remove ${c.name}?`}
        description="Assistants using it lose access."
        confirmLabel="Remove"
        destructive
        loading={deleting}
        onConfirm={remove}
      />
    </Section>
  )
}
