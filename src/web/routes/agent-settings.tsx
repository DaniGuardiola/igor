import { useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from '@tanstack/react-router'
import { ArrowLeft, Brain, Check, FileText, FolderOpen, Plus, Trash2 } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { AgentDetail, UpdateAgentInput } from '@shared/api'
import type { Agent, ApprovalMode, BrainId, Effort, MemoryFile } from '@shared/types'
import { AvatarPicker } from '@web/components/avatar-picker'
import { ConnectorIcon } from '@web/components/icons'
import { MovedRedirect } from '@web/components/moved-redirect'
import { WhatItSees } from '@web/components/what-it-sees'
import { PageHeader } from '@web/components/shell/app-shell'
import { BrainMark, brainState, connectorTone } from '@web/components/status'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Confirm, Dialog } from '@web/components/ui/dialog'
import { Hint, Input, Label, Select, Textarea } from '@web/components/ui/input'
import { Empty, Section, Skeleton } from '@web/components/ui/misc'
import { Pill } from '@web/components/ui/pill'
import { Segmented } from '@web/components/ui/segmented'
import { Spinner } from '@web/components/ui/spinner'
import { Switch } from '@web/components/ui/switch'
import { api, humanError } from '@web/lib/api'
import { keys, useAgentAvatars, useAgentBySlug, useAgentDetail, useBrains, useConnectors, useMatrixAccounts, useMemory } from '@web/lib/queries'
import { cn, formatBytes, formatRelative } from '@web/lib/utils'

export function AgentSettingsPage() {
  const { slug } = useParams({ from: '/shell/a/$slug/settings' })
  const { agent, moved, isLoading } = useAgentBySlug(slug)
  const detail = useAgentDetail(agent?.id)
  if (moved) return <MovedRedirect moved={moved} suffix="settings" />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader>
        {agent ? (
          <Link
            to="/a/$slug"
            params={{ slug: agent.slug }}
            aria-label={`Back to ${agent.name}`}
            className={buttonVariants({ variant: 'quiet', size: 'icon-sm' })}
          >
            <ArrowLeft />
          </Link>
        ) : null}
        <h1 className="truncate text-[15px] font-semibold tracking-tight">{agent ? `${agent.name}'s settings` : 'Settings'}</h1>
      </PageHeader>
      {isLoading || (agent && detail.isLoading) ? (
        <div className="mx-auto w-full max-w-[680px] space-y-4 px-6 pt-8">
          <Skeleton className="h-20 rounded-2xl" />
          <Skeleton className="h-48 rounded-2xl" />
        </div>
      ) : !agent ? (
        <Empty title="No assistant by that name" className="pt-24" />
      ) : detail.error ? (
        <Empty title="Couldn't load the settings" className="pt-24">
          {humanError(detail.error)}
        </Empty>
      ) : detail.data ? (
        <SettingsForm key={agent.id} detail={detail.data} />
      ) : null}
    </div>
  )
}

interface Draft {
  name: string
  description: string
  avatar: string | null
  instructions: string
  brain: BrainId
  model: string
  effort: Effort
  approvals: ApprovalMode
  connectors: string[]
  matrixBotId: string | null
}

function draftFrom(d: AgentDetail, botId: string | null): Draft {
  const a = d.agent
  return {
    name: a.name,
    description: a.description,
    avatar: a.avatar,
    instructions: d.instructions,
    brain: a.brain,
    model: a.model,
    effort: a.effort,
    approvals: a.approvals,
    connectors: [...a.connectors].sort(),
    matrixBotId: botId,
  }
}

const EFFORTS: { value: Effort; label: string }[] = [
  { value: 'low', label: 'Quick' },
  { value: 'medium', label: 'Balanced' },
  { value: 'high', label: 'Thorough' },
  { value: 'xhigh', label: 'Deepest' },
]

const APPROVALS: { value: ApprovalMode; title: string; body: string }[] = [
  {
    value: 'smart',
    title: 'Ask when it matters',
    body: 'Always asks before spending money or deleting things. Asks before writing to people only when you didn’t just ask for it.',
  },
  { value: 'always', title: 'Always ask first', body: 'Asks before every message, payment or deletion, even right after you asked.' },
  { value: 'never', title: 'Never ask', body: 'Acts on its own every time. Only for assistants you fully trust.' },
]

function SettingsForm({ detail }: { detail: AgentDetail }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const matrixAccounts = useMatrixAccounts()
  const brains = useBrains()
  const connectors = useConnectors()
  const agent = detail.agent
  const currentBot = matrixAccounts.data?.find((b) => b.agentId === agent.id)?.id ?? null
  const initial = useMemo(() => draftFrom(detail, currentBot), [detail, currentBot])
  const [draft, setDraft] = useState<Draft>(initial)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  // When the server copy changes (saved elsewhere, or the Matrix accounts finished loading), every
  // field you haven't touched follows it; only your own edits stay. (All-or-nothing would keep a
  // stale "not on Matrix" after an early edit, and Save would then detach the account.)
  const [base, setBase] = useState(initial)
  useEffect(() => {
    setDraft((d) => {
      const out = { ...d }
      for (const k of Object.keys(initial) as (keyof Draft)[]) {
        if (JSON.stringify(d[k]) === JSON.stringify(base[k])) (out as Record<keyof Draft, unknown>)[k] = initial[k]
      }
      return out
    })
    setBase(initial)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial])

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }))
  const changes = useMemo(() => {
    const out: UpdateAgentInput = {}
    if (draft.name !== initial.name) out.name = draft.name.trim()
    if (draft.description !== initial.description) out.description = draft.description.trim()
    if (draft.avatar !== initial.avatar) out.avatar = draft.avatar
    if (draft.instructions !== initial.instructions) out.instructions = draft.instructions
    if (draft.brain !== initial.brain) out.brain = draft.brain
    if (draft.model !== initial.model) out.model = draft.model
    if (draft.effort !== initial.effort) out.effort = draft.effort
    if (draft.approvals !== initial.approvals) out.approvals = draft.approvals
    if (draft.connectors.join() !== initial.connectors.join()) out.connectors = draft.connectors
    // before the accounts load, "not on Matrix" only means "don't know yet"
    if (matrixAccounts.data && draft.matrixBotId !== initial.matrixBotId) out.matrixBotId = draft.matrixBotId
    return out
  }, [draft, initial, matrixAccounts.data])
  const dirty = Object.keys(changes).length > 0
  const valid = draft.name.trim().length > 0

  const save = async () => {
    setSaving(true)
    try {
      const updated = await api.updateAgent(agent.id, changes)
      qc.setQueryData(keys.agent(agent.id), updated)
      qc.setQueryData(keys.agents, (list: Agent[] | undefined) => list?.map((a) => (a.id === agent.id ? updated.agent : a)))
      void qc.invalidateQueries({ queryKey: keys.memory(agent.id) })
      if (changes.matrixBotId !== undefined) void qc.invalidateQueries({ queryKey: keys.matrixAccounts })
      if (changes.avatar !== undefined) void qc.invalidateQueries({ queryKey: keys.avatars(agent.id) })
      toast.success('Saved.')
      if (updated.agent.slug !== agent.slug) void navigate({ to: '/a/$slug/settings', params: { slug: updated.agent.slug }, replace: true })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    setDeleting(true)
    try {
      await api.deleteAgent(agent.id)
      await qc.invalidateQueries({ queryKey: keys.agents })
      void qc.invalidateQueries({ queryKey: keys.setup })
      toast(`${agent.name} is gone.`)
      void navigate({ to: '/', replace: true })
    } catch (e) {
      toast.error(humanError(e))
      setDeleting(false)
    }
  }

  const brain = brains.data?.find((b) => b.id === draft.brain)

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
        <div className="mx-auto w-full max-w-[680px] divide-y px-4 pb-32 sm:px-6">
          <Section title="Profile">
            <div className="flex items-start gap-4">
              <div className="flex shrink-0 flex-col items-center gap-2">
                <AvatarPicker name={draft.name || agent.name} value={draft.avatar} onChange={(v) => set('avatar', v)} size={64} />
                <PastPictures agentId={agent.id} value={draft.avatar} onPick={(v) => set('avatar', v)} />
              </div>
              <div className="min-w-0 flex-1 space-y-3">
                <div>
                  <Label htmlFor="s-name">Name</Label>
                  <Input id="s-name" value={draft.name} onChange={(e) => set('name', e.target.value)} maxLength={40} />
                </div>
                <div>
                  <Label htmlFor="s-desc">What they're for</Label>
                  <Input id="s-desc" value={draft.description} onChange={(e) => set('description', e.target.value)} maxLength={120} />
                </div>
              </div>
            </div>
          </Section>

          <Section title="Personality & instructions" description="How they talk and what they look after. Markdown is fine.">
            <Textarea
              aria-label="Instructions"
              value={draft.instructions}
              onChange={(e) => set('instructions', e.target.value)}
              className="min-h-72 font-mono text-[13.5px] leading-relaxed sm:text-[13.5px]"
              spellCheck
            />
          </Section>

          <Section title="Brain">
            <div className="grid gap-2.5 sm:grid-cols-2">
              {(brains.data ?? []).map((b) => {
                const st = brainState(b)
                const selected = b.id === draft.brain
                return (
                  <button
                    key={b.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      set('brain', b.id)
                      if (b.id !== draft.brain) set('model', b.defaultModel)
                    }}
                    className={cn(
                      'flex items-center gap-3 rounded-2xl border bg-card p-3.5 text-left shadow-soft transition-all outline-none focus-visible:ring-[3px] focus-visible:ring-ring',
                      selected ? 'border-foreground/70 ring-1 ring-foreground/70' : 'hover:border-border-strong',
                    )}
                  >
                    <BrainMark id={b.id} className="size-9" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14.5px] font-medium">{b.name}</span>
                      <span className="mt-0.5 block">
                        <Pill tone={st.tone} dot className="h-5 px-2 text-[11px]">
                          {st.label}
                        </Pill>
                      </span>
                    </span>
                    {selected ? <Check className="size-4" strokeWidth={2.5} /> : null}
                  </button>
                )
              })}
            </div>
            {brain && brain.state !== 'ready' && brain.detail ? <Hint className="text-warning-foreground">{brain.detail}</Hint> : null}
            <div className="mt-4 grid gap-4 sm:grid-cols-[1fr_auto]">
              <div>
                <Label htmlFor="s-model">Model</Label>
                <Select id="s-model" value={draft.model} onChange={(e) => set('model', e.target.value)}>
                  {(brain?.models ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                  {brain && !brain.models.some((m) => m.id === draft.model) ? <option value={draft.model}>{draft.model}</option> : null}
                </Select>
              </div>
              <div>
                <Label>Effort</Label>
                <Segmented aria-label="Effort" value={draft.effort} onChange={(v) => set('effort', v)} options={EFFORTS} className="h-11 w-full items-center sm:w-auto" />
              </div>
            </div>
          </Section>

          <Section title="Asking before acting">
            <div role="radiogroup" aria-label="Approvals" className="space-y-2">
              {APPROVALS.map((o) => {
                const selected = draft.approvals === o.value
                return (
                  <button
                    key={o.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => set('approvals', o.value)}
                    className={cn(
                      'flex w-full items-start gap-3 rounded-2xl border bg-card px-4 py-3 text-left transition-all outline-none focus-visible:ring-[3px] focus-visible:ring-ring',
                      selected ? 'border-foreground/70 ring-1 ring-foreground/70' : 'hover:border-border-strong',
                    )}
                  >
                    <span
                      className={cn(
                        'mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full border-[1.5px]',
                        selected ? 'border-foreground' : 'border-border-strong',
                      )}
                    >
                      {selected ? <span className="size-2 rounded-full bg-foreground" /> : null}
                    </span>
                    <span>
                      <span className="block text-[14.5px] font-medium">
                        {o.title}
                        {o.value === 'smart' ? <span className="ml-2 text-[12px] font-normal text-subtle-foreground">recommended</span> : null}
                      </span>
                      <span className="mt-0.5 block text-[13px] leading-snug text-muted-foreground">{o.body}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </Section>

          <Section title="Connectors" description={`What ${draft.name || agent.name} can use.`}>
            {connectors.isLoading ? (
              <Skeleton className="h-40 rounded-2xl" />
            ) : (
              <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-soft">
                {connectors.data?.filter((c) => c.state !== 'disabled' || draft.connectors.includes(c.id)).map((c) => {
                  const on = draft.connectors.includes(c.id)
                  const st = connectorTone(c)
                  return (
                    <li key={c.id} className="flex items-center gap-3 px-4 py-3">
                      <ConnectorIcon name={c.icon} className="size-[18px] shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14px] font-medium">{c.name}</span>
                        {c.state !== 'ready' ? <span className="block text-[12.5px] text-muted-foreground">{c.stateDetail ?? st.label}</span> : null}
                      </span>
                      <Switch
                        checked={on}
                        onCheckedChange={(v) =>
                          set('connectors', v ? [...draft.connectors, c.id].sort() : draft.connectors.filter((x) => x !== c.id))
                        }
                        aria-label={`Use ${c.name}`}
                      />
                    </li>
                  )
                })}
                <li>
                  <Link to="/connectors" className="block px-4 py-3 text-[13.5px] text-muted-foreground outline-none hover:text-foreground focus-visible:bg-accent">
                    Connect something else…
                  </Link>
                </li>
              </ul>
            )}
          </Section>

          <Section title="Matrix" description="Talk to them from a Matrix app like Element or Beeper. Same conversation as here.">
            {detail.matrix ? (
              <div className="mb-3 flex items-center gap-2 text-[13.5px]">
                <Pill tone={detail.matrix.state === 'connected' ? 'success' : detail.matrix.state === 'error' ? 'danger' : 'neutral'} dot>
                  {detail.matrix.state === 'connected' ? 'Connected' : detail.matrix.state === 'error' ? 'Not working' : 'Off'}
                </Pill>
                <span className="truncate text-muted-foreground" title={detail.matrix.botUserId}>
                  {detail.matrix.detail ?? detail.matrix.botUserId}
                </span>
              </div>
            ) : null}
            {matrixAccounts.data && matrixAccounts.data.length > 0 ? (
              <>
                <Select aria-label="Matrix account" value={draft.matrixBotId ?? ''} onChange={(e) => set('matrixBotId', e.target.value || null)}>
                  <option value="">Not on Matrix</option>
                  {matrixAccounts.data.map((b) => (
                    <option key={b.id} value={b.id} disabled={!!b.agentId && b.agentId !== agent.id}>
                      {b.userId}
                      {b.agentId && b.agentId !== agent.id ? ` (used by ${b.inUseBy ?? 'another assistant'})` : ''}
                    </option>
                  ))}
                </Select>
                <Hint>
                  <Link to="/settings" hash="matrix" className="underline underline-offset-2 hover:text-foreground">
                    Manage Matrix accounts
                  </Link>
                </Hint>
              </>
            ) : (
              <p className="text-[13.5px] text-muted-foreground">
                Each assistant needs a Matrix account of its own.{' '}
                <Link to="/settings" hash="matrix" className="font-medium text-foreground underline underline-offset-2">
                  Add one in Settings
                </Link>
              </p>
            )}
          </Section>

          <Section title="Memory" description="What they remember. Shared notes are visible to every assistant.">
            <MemoryBrowser agent={agent} />
          </Section>

          <WhatItSees agentId={agent.id} name={agent.name} />

          <Section title="Danger zone">
            <div className="flex flex-col gap-3 rounded-2xl border border-destructive/25 p-4 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <p className="text-[14.5px] font-medium">Delete {agent.name}</p>
                <p className="text-[13px] text-muted-foreground">Their conversation, schedules and own memory go too. Shared notes stay.</p>
              </div>
              <Button variant="destructive-ghost" onClick={() => setConfirmDelete(true)}>
                <Trash2 /> Delete
              </Button>
            </div>
          </Section>
        </div>
      </div>

      <AnimatePresence>
        {dirty ? (
          <motion.div
            initial={{ y: 24, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 24, opacity: 0 }}
            className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-4 pb-[max(16px,env(safe-area-inset-bottom))] lg:left-[272px]"
          >
            <div className="pointer-events-auto flex w-full max-w-[520px] items-center gap-3 rounded-full border bg-popover py-2 pr-2 pl-5 shadow-pop">
              <span className="flex-1 text-[14px] text-muted-foreground">Unsaved changes</span>
              <Button variant="ghost" size="sm" onClick={() => setDraft(initial)} disabled={saving}>
                Discard
              </Button>
              <Button size="sm" onClick={save} loading={saving} disabled={!valid}>
                Save
              </Button>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <Confirm
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${agent.name}?`}
        description="This can't be undone."
        confirmLabel={`Delete ${agent.name}`}
        destructive
        loading={deleting}
        onConfirm={remove}
      />
    </>
  )
}

/** Earlier pictures (uploaded, or drawn by the assistant itself), to switch back with one tap. */
function PastPictures({ agentId, value, onPick }: { agentId: string; value: string | null; onPick: (url: string) => void }) {
  const avatars = useAgentAvatars(agentId)
  const others = (avatars.data ?? []).filter((o) => o.url !== value).slice(0, 4)
  if (others.length === 0) return null
  return (
    <div className="flex max-w-[72px] flex-wrap justify-center gap-1" aria-label="Earlier pictures">
      {others.map((o) => (
        <button
          key={o.url}
          type="button"
          onClick={() => onPick(o.url)}
          title={o.kind === 'drawn' ? 'Drawn by them' : 'Uploaded earlier'}
          aria-label={o.kind === 'drawn' ? 'Use their drawing' : 'Use this earlier picture'}
          className="size-7 overflow-hidden rounded-full opacity-80 ring-1 ring-border transition-opacity outline-none hover:opacity-100 focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          <img src={o.url} alt="" className="size-full object-cover" />
        </button>
      ))}
    </div>
  )
}

function slugify(s: string) {
  return (
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'note'
  )
}

function MemoryBrowser({ agent }: { agent: Agent }) {
  const memory = useMemory(agent.id)
  const [editing, setEditing] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  if (memory.isLoading) return <Skeleton className="h-32 rounded-2xl" />
  if (memory.error) return <p className="text-[13.5px] text-muted-foreground">{humanError(memory.error)}</p>
  const files = memory.data ?? []
  // its folder (agents/<folder>/memory) from a note's path: the folder doesn't follow renames like the slug
  const memoryDir = files.find((f) => f.scope === 'agent')?.path.split('/').slice(0, 3).join('/')
  const groups: { label: string; files: MemoryFile[] }[] = [
    { label: `${agent.name}'s notes`, files: files.filter((f) => f.scope === 'agent') },
    { label: 'Shared', files: files.filter((f) => f.scope === 'shared') },
  ]
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <div key={g.label}>
          <p className="mb-1.5 text-[12px] font-medium text-subtle-foreground">{g.label}</p>
          {g.files.length === 0 ? (
            <p className="rounded-xl border border-dashed px-4 py-3 text-[13.5px] text-muted-foreground">Nothing yet.</p>
          ) : (
            <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-soft">
              {g.files.map((f) => (
                <li key={f.path}>
                  <button
                    type="button"
                    onClick={() => setEditing(f.path)}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-accent/60"
                  >
                    <FileText className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px]">{f.title}</span>
                      <span className="block text-[12px] text-muted-foreground">
                        {formatBytes(f.size)} · {formatRelative(f.updatedAt)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => setCreating(true)}>
          <Plus /> New note
        </Button>
        {memoryDir ? (
          <Link to="/computer" search={{ tab: 'files', path: memoryDir }} className={buttonVariants({ variant: 'quiet', size: 'sm' })}>
            <FolderOpen /> Open in Files
          </Link>
        ) : null}
      </div>
      {editing ? <MemoryEditor path={editing} agentId={agent.id} onClose={() => setEditing(null)} /> : null}
      {creating ? <NewNote agent={agent} onClose={() => setCreating(false)} onCreated={(p) => (setCreating(false), setEditing(p))} /> : null}
    </div>
  )
}

function NewNote({ agent, onClose, onCreated }: { agent: Agent; onClose: () => void; onCreated: (path: string) => void }) {
  const qc = useQueryClient()
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const create = async () => {
    setBusy(true)
    try {
      const path = `agents/${agent.slug}/memory/${slugify(title)}.md`
      await api.saveMemoryFile(path, `# ${title.trim()}\n\n`)
      void qc.invalidateQueries({ queryKey: keys.memory(agent.id) })
      onCreated(path)
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="New note"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={create} loading={busy} disabled={!title.trim()}>
            Create
          </Button>
        </>
      }
    >
      <Label htmlFor="note-title">Title</Label>
      <Input
        id="note-title"
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Travel preferences"
        onKeyDown={(e) => e.key === 'Enter' && title.trim() && void create()}
      />
    </Dialog>
  )
}

function MemoryEditor({ path, agentId, onClose }: { path: string; agentId: string; onClose: () => void }) {
  const qc = useQueryClient()
  const [content, setContent] = useState<string | null>(null)
  const [original, setOriginal] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    const ctrl = new AbortController()
    api
      .memoryFile(path)
      .then((f) => {
        if (ctrl.signal.aborted) return
        setContent(f.content)
        setOriginal(f.content)
      })
      .catch((e) => !ctrl.signal.aborted && setError(humanError(e)))
    return () => ctrl.abort()
  }, [path])

  const save = async () => {
    if (content === null) return
    setSaving(true)
    try {
      await api.saveMemoryFile(path, content)
      void qc.invalidateQueries({ queryKey: keys.memory(agentId) })
      toast.success('Saved.')
      onClose()
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    setDeleting(true)
    try {
      await api.deleteMemoryFile(path)
      void qc.invalidateQueries({ queryKey: keys.memory(agentId) })
      onClose()
    } catch (e) {
      toast.error(humanError(e))
      setDeleting(false)
    }
  }

  return (
    <>
      <Dialog
        open={!confirm}
        onOpenChange={(o) => !o && onClose()}
        title={
          <span className="flex items-center gap-2">
            <Brain className="size-4 text-muted-foreground" />
            <span className="truncate font-mono text-[14px]">{path}</span>
          </span>
        }
        className="sm:w-[min(720px,calc(100vw-2rem))]"
        footer={
          <>
            <Button variant="destructive-ghost" className="mr-auto" onClick={() => setConfirm(true)} disabled={content === null}>
              <Trash2 /> Delete
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={save} loading={saving} disabled={content === null || content === original}>
              Save
            </Button>
          </>
        }
      >
        {error ? (
          <p className="py-6 text-center text-[14px] text-muted-foreground">{error}</p>
        ) : content === null ? (
          <div className="flex justify-center py-10 text-muted-foreground">
            <Spinner />
          </div>
        ) : (
          <Textarea
            aria-label="Note"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            className="min-h-[50dvh] font-mono text-[13.5px] leading-relaxed sm:text-[13.5px]"
          />
        )}
      </Dialog>
      <Confirm
        open={confirm}
        onOpenChange={setConfirm}
        title="Delete this note?"
        description="They'll forget what's in it."
        confirmLabel="Delete"
        destructive
        loading={deleting}
        onConfirm={remove}
      />
    </>
  )
}
