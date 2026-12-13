// Health: one calm line, and the details behind it when you want them. Nothing here acts on its own:
// stopping, updating, going back and clearing caches are your buttons.
import { useQueryClient } from '@tanstack/react-query'
import { Archive, ChevronDown, Cpu, HardDrive, Layers, PackagePlus, RotateCcw, Sparkles, Square, Trash2, Users, Wrench } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { ComputerHealth, HealthDisk, InstalledExtra } from '@shared/types'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button } from '@web/components/ui/button'
import { Confirm } from '@web/components/ui/dialog'
import { Empty, Skeleton } from '@web/components/ui/misc'
import { Dot, Pill, type Tone } from '@web/components/ui/pill'
import { api, humanError } from '@web/lib/api'
import { keys, useAgents, useComputer, useComputerHealth, useMachine } from '@web/lib/queries'
import { cn, formatRelative } from '@client/format'
import { readLocal, writeLocal } from '@web/lib/storage'
import { StartComputerButton } from './computer-off'

const OPEN_KEY = 'igor.computer.health.open'

const LEVEL: Record<ComputerHealth['level'], Tone> = { ok: 'success', warn: 'warning', down: 'neutral' }

export function gb(n: number | null | undefined, digits = 1): string {
  if (n == null) return '–'
  const g = n / 1024 ** 3
  if (g < 1) return `${Math.round(n / 1024 ** 2)} MB`
  return `${g.toFixed(g >= 100 ? 0 : digits).replace(/\.0$/, '')} GB`
}

export function age(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))}s`
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min`
  if (seconds < 48 * 3600) return `${Math.round(seconds / 3600)} h`
  return `${Math.round(seconds / 86400)} days`
}

export function HealthPanel() {
  const health = useComputerHealth(15_000)
  const computer = useComputer()
  const [open, setOpen] = useState(() => readLocal(OPEN_KEY) === '1')
  const toggle = () => {
    setOpen((o) => {
      writeLocal(OPEN_KEY, o ? null : '1')
      return !o
    })
  }
  const h = health.data

  return (
    <div className="h-full overflow-y-auto scrollbar-thin">
      <div className="w-full max-w-[760px] pb-8">
        {health.isLoading ? (
          <Skeleton className="h-16 rounded-2xl" />
        ) : !h ? (
          <Empty title="Couldn't check the computer" className="pt-16">
            {humanError(health.error)}
          </Empty>
        ) : (
          <>
            {h.level === 'down' && computer.data?.state === 'stopped' ? (
              <div className="mb-3 flex items-center gap-3 rounded-2xl border bg-card px-4 py-3 shadow-soft">
                <p className="min-w-0 flex-1 text-[13.5px] text-muted-foreground">The computer is off. It starts by itself when an assistant needs it.</p>
                <StartComputerButton status={computer.data} size="sm" />
              </div>
            ) : null}
            <button
              type="button"
              onClick={toggle}
              aria-expanded={open}
              className="flex w-full items-center gap-3 rounded-2xl border bg-card px-4 py-3.5 text-left shadow-soft transition-colors outline-none hover:border-border-strong focus-visible:ring-[3px] focus-visible:ring-ring"
            >
              <Dot tone={LEVEL[h.level]} className="shrink-0" />
              <span className="min-w-0 flex-1 text-[14.5px] leading-snug">{h.summary}</span>
              <span className="hidden shrink-0 text-[12.5px] text-subtle-foreground sm:block">{open ? 'Less' : 'Details'}</span>
              <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
            </button>
            <AnimatePresence initial={false}>
              {open ? (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
                  <Details h={h} />
                </motion.div>
              ) : null}
            </AnimatePresence>
          </>
        )}
      </div>
    </div>
  )
}

function Details({ h }: { h: ComputerHealth }) {
  return (
    <div className="space-y-6 pt-6">
      {h.memory ? (
        <Block icon={<Cpu />} title="Memory" note={h.chromeRssBytes ? `Chrome uses ${gb(h.chromeRssBytes)}` : undefined}>
          <Meter
            used={h.memory.currentBytes}
            total={h.memory.maxBytes}
            peak={h.memory.peakBytes}
            label={`${gb(h.memory.currentBytes)} of ${gb(h.memory.maxBytes, 0)}`}
            detail={h.memory.peakBytes ? `peak ${gb(h.memory.peakBytes)}` : null}
          />
        </Block>
      ) : null}

      {h.disks.length ? (
        <Block icon={<HardDrive />} title="Disk">
          <div className="space-y-3.5">
            {h.disks.map((d) => (
              <DiskRow key={d.id} d={d} />
            ))}
          </div>
        </Block>
      ) : null}

      {/* what's read from inside the computer: only when it could be read (not "none" while it's off) */}
      {h.generatedAt ? <Sessions h={h} /> : null}
      <LongLived h={h} />
      <Software h={h} />
      {h.generatedAt ? <Extras h={h} /> : null}
      <Chores h={h} />

      {h.generatedAt ? <p className="text-center text-[12px] text-subtle-foreground">Checked {formatRelative(h.generatedAt)}</p> : null}
    </div>
  )
}

function Block({ icon, title, note, action, children }: { icon: ReactNode; title: string; note?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-center gap-2 px-1">
        <span className="text-muted-foreground [&_svg]:size-4">{icon}</span>
        <h3 className="shrink-0 text-[14px] font-semibold tracking-tight whitespace-nowrap">{title}</h3>
        {note ? <span className="min-w-0 truncate text-[12.5px] text-muted-foreground max-sm:hidden">· {note}</span> : null}
        <span className="ml-auto">{action}</span>
      </div>
      <div className="rounded-2xl border bg-card px-4 py-3.5 shadow-soft">{children}</div>
    </section>
  )
}

/** caches have no size of their own: the bar fills toward the weekly tidy's 5 GB threshold */
const CACHE_SOFT_BYTES = 5 * 1024 ** 3

function Meter({ used, total, peak, label, detail, warn }: { used: number; total: number | null; peak?: number | null; label: string; detail?: string | null; warn?: boolean }) {
  const pct = total ? Math.min(100, (used / total) * 100) : 0
  const peakPct = total && peak ? Math.min(100, (peak / total) * 100) : null
  return (
    <div>
      <div className="mb-1.5 flex items-baseline gap-2 text-[13.5px]">
        <span className="font-medium tabular-nums">{label}</span>
        {detail ? <span className="text-[12.5px] text-muted-foreground">{detail}</span> : null}
      </div>
      <div className="relative h-2 overflow-hidden rounded-full bg-muted">
        <div className={cn('h-full rounded-full', warn ? 'bg-warning' : 'bg-foreground/70')} style={{ width: `${pct}%` }} />
        {peakPct !== null ? <div className="absolute inset-y-0 w-0.5 bg-foreground/35" style={{ left: `calc(${peakPct}% - 1px)` }} title="Peak" /> : null}
      </div>
    </div>
  )
}

function DiskRow({ d }: { d: HealthDisk }) {
  const qc = useQueryClient()
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const clear = async () => {
    setBusy(true)
    try {
      const r = await api.clearCaches()
      toast.success(`Cleared ${gb(r.freedBytes)}.`)
      setConfirm(false)
      void qc.invalidateQueries({ queryKey: keys.computerHealth })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flex items-end gap-3">
      <div className="min-w-0 flex-1">
        <p className="mb-0.5 text-[12.5px] text-muted-foreground">
          {d.label}
          {d.warn ? <span className="text-warning-foreground"> · getting full</span> : null}
        </p>
        {d.id === 'cache' ? (
          <Meter used={d.usedBytes} total={Math.max(CACHE_SOFT_BYTES, d.usedBytes)} label={`${gb(d.usedBytes)} used`} detail="cleaned up weekly" warn={d.warn} />
        ) : (
          <Meter used={d.usedBytes} total={d.sizeBytes} label={`${gb(d.freeBytes)} free`} detail={`of ${gb(d.sizeBytes, 0)}`} warn={d.warn} />
        )}
      </div>
      {d.id === 'cache' ? (
        <>
          <Button variant="outline" size="xs" onClick={() => setConfirm(true)} disabled={d.usedBytes === 0}>
            <Trash2 /> Clear
          </Button>
          <Confirm
            open={confirm}
            onOpenChange={setConfirm}
            title="Clear the caches?"
            description={`Frees about ${gb(d.usedBytes)}. Only download caches (npm, pip, uv) live there: the next install is a little slower, nothing else changes.`}
            confirmLabel="Clear caches"
            loading={busy}
            onConfirm={clear}
          />
        </>
      ) : null}
    </div>
  )
}

const KIND: Record<string, string> = { claude: 'Claude', codex: 'ChatGPT', 'sign-in': 'Signing in', other: 'Helper' }

function Sessions({ h }: { h: ComputerHealth }) {
  const qc = useQueryClient()
  const agents = useAgents()
  const [stopping, setStopping] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const asked = h.sessions.find((s) => s.session === confirm)
  const stop = async (session: string) => {
    setStopping(session)
    try {
      await api.stopSession(session)
      toast('Stopped. It starts again by itself the next time it’s needed.')
      setConfirm(null)
      void qc.invalidateQueries({ queryKey: keys.computerHealth })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setStopping(null)
    }
  }
  return (
    <Block icon={<Users />} title="Assistants running" note={h.sessions.length ? `${h.sessions.length} open` : undefined}>
      {h.sessions.length === 0 ? (
        <p className="text-[13.5px] text-muted-foreground">None right now. Each one opens when an assistant has something to do and closes after 10 quiet minutes.</p>
      ) : (
        <ul className="-my-1.5 divide-y">
          {h.sessions.map((s) => {
            const agent = agents.data?.find((a) => a.id === s.agentId)
            return (
              <li key={s.session} className="flex items-center gap-3 py-2.5">
                <AgentAvatar name={s.agentName ?? KIND[s.kind]} src={agent?.avatar} size={30} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-medium">
                    {s.agentName ?? KIND[s.kind]}
                    {s.threadTitle ? <span className="font-normal text-muted-foreground"> · {s.threadTitle}</span> : null}
                  </p>
                  <p className="text-[12.5px] text-muted-foreground tabular-nums">
                    {KIND[s.kind]} · open {age(s.ageSeconds)} · {gb(s.rssBytes)}
                  </p>
                </div>
                <Button variant="quiet" size="xs" onClick={() => setConfirm(s.session)}>
                  <Square className="fill-current" /> Stop
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      <Confirm
        open={!!asked}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Stop ${asked?.agentName ?? 'this session'}?`}
        description={`If ${asked?.agentName ?? 'it'} is in the middle of something${asked?.threadTitle ? ` in ${asked.threadTitle}` : ''}, that stops too. It opens again by itself the next time it’s needed.`}
        confirmLabel="Stop it"
        destructive
        loading={!!asked && stopping === asked.session}
        onConfirm={() => asked && stop(asked.session)}
      />
    </Block>
  )
}

function LongLived({ h }: { h: ComputerHealth }) {
  const qc = useQueryClient()
  const [confirm, setConfirm] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  if (h.longLived.length === 0) return null
  const p = h.longLived.find((x) => x.pid === confirm)
  const stop = async () => {
    if (confirm === null) return
    setBusy(true)
    try {
      await api.stopProcess(confirm)
      toast('Stopped.')
      setConfirm(null)
      void qc.invalidateQueries({ queryKey: keys.computerHealth })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Block icon={<Layers />} title="Running in the background" note="over a day old and using a lot of memory">
      <ul className="-my-1.5 divide-y">
        {h.longLived.map((x) => (
          <li key={x.pid} className="flex items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[14px] font-medium">{x.name}</p>
              <p className="truncate font-mono text-[11.5px] text-muted-foreground" title={x.command}>
                {x.command}
              </p>
              <p className="text-[12.5px] text-muted-foreground tabular-nums">
                {age(x.ageSeconds)} · {gb(x.rssBytes)}
              </p>
            </div>
            <Button variant="quiet" size="xs" onClick={() => setConfirm(x.pid)}>
              <Square className="fill-current" /> Stop
            </Button>
          </li>
        ))}
      </ul>
      <Confirm
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Stop ${p?.name ?? 'this'}?`}
        description="An assistant may have started it on purpose (a server, a long job). It won't come back by itself."
        confirmLabel="Stop it"
        destructive
        loading={busy}
        onConfirm={stop}
      />
    </Block>
  )
}

function Software({ h }: { h: ComputerHealth }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState<'update' | 'back' | null>(null)
  const [confirmBack, setConfirmBack] = useState(false)
  const img = h.image
  if (!img) return null
  const run = async (what: 'update' | 'back') => {
    setBusy(what)
    try {
      const status = what === 'update' ? await api.updateComputer() : await api.rollbackComputer()
      qc.setQueryData(keys.computer, status)
      void qc.invalidateQueries({ queryKey: keys.computerHealth })
      toast(what === 'update' ? 'Updating. The computer restarts in a moment.' : 'Going back to the previous version.')
      setConfirmBack(false)
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBusy(null)
    }
  }
  const tag = img.current?.split(':').pop() ?? null
  const working = img.phase !== 'idle'
  return (
    <Block icon={<Sparkles />} title="Software">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-medium">{img.updateReady ? 'An update is ready' : working ? 'Getting an update' : 'Up to date'}</p>
          <p className="text-[12.5px] text-muted-foreground">
            {[
              working && img.progress ? img.progress : null,
              img.updateReady && !h.canUpdateNow && img.waitingFor ? `Waits while ${img.waitingFor}` : null,
              tag ? (
                <>
                  version <span className="font-mono">{tag}</span>
                </>
              ) : (
                'version unknown'
              ),
            ]
              .filter(Boolean)
              .map((part, i) => (
                <span key={i}>
                  {i > 0 ? ' · ' : null}
                  {part}
                </span>
              ))}
          </p>
          {img.error ? <p className="mt-1 text-[12.5px] text-destructive">{img.error}</p> : img.notice ? <p className="mt-1 text-[12.5px] text-muted-foreground">{img.notice}</p> : null}
        </div>
        <div className="flex shrink-0 gap-2">
          {img.previous ? (
            <Button variant="ghost" size="sm" onClick={() => setConfirmBack(true)} disabled={!!busy}>
              <RotateCcw /> Go back to previous
            </Button>
          ) : null}
          {img.updateReady ? (
            <Button size="sm" onClick={() => run('update')} loading={busy === 'update'} disabled={!h.canUpdateNow || !!busy} title={h.canUpdateNow ? undefined : (img.waitingFor ?? undefined)}>
              Update now
            </Button>
          ) : null}
        </div>
      </div>
      <Confirm
        open={confirmBack}
        onOpenChange={setConfirmBack}
        title="Go back to the previous version?"
        description="The computer restarts with the software it had before. Files, logins and installs stay. The newer version isn't used again until the next update."
        confirmLabel="Go back"
        loading={busy === 'back'}
        onConfirm={() => run('back')}
      />
    </Block>
  )
}

const EXTRA_KIND: Record<InstalledExtra['kind'], string> = { apt: 'System package', uv: 'Python tool', npm: 'Node tool', pipx: 'Python tool', bin: 'Program' }

function Extras({ h }: { h: ComputerHealth }) {
  const machine = useMachine()
  const qc = useQueryClient()
  const [baking, setBaking] = useState<string | null>(null)
  const items = h.extras.items
  const bake = async (x: InstalledExtra) => {
    setBaking(`${x.kind}:${x.name}`)
    try {
      const r = await api.bakeExtra(x.kind, x.name)
      toast.success(r.note, { duration: 9000 })
      void qc.invalidateQueries({ queryKey: keys.computerHealth })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBaking(null)
    }
  }
  return (
    <Block icon={<PackagePlus />} title="Installed extras" note={items.length ? 'added by the assistants or you, on top of the image' : undefined}>
      {items.length === 0 ? (
        <p className="text-[13.5px] text-muted-foreground">Nothing extra. What the assistants install with apt, uv or npm shows up here.</p>
      ) : (
        <>
          <ul className="-my-1.5 divide-y">
            {items.map((x) => {
              const id = `${x.kind}:${x.name}`
              return (
                <li key={id} className="flex items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14px]">
                      <span className="font-mono text-[13px] font-medium">{x.name}</span>
                      {x.version ? <span className="text-muted-foreground"> {x.version}</span> : null}
                    </p>
                    <p className="truncate text-[12.5px] text-muted-foreground">
                      {EXTRA_KIND[x.kind]}
                      {x.date ? ` · ${x.date}` : ''}
                      {x.shadows ? <span className="text-warning-foreground"> · used instead of {x.shadows}</span> : null}
                    </p>
                  </div>
                  {x.baked ? (
                    <Pill tone="success">In the image</Pill>
                  ) : h.extras.bakeable && x.bakeInto ? (
                    <Button variant="outline" size="xs" onClick={() => bake(x)} loading={baking === id} disabled={!!baking}>
                      {baking === id ? null : <Archive />} Bake into image
                    </Button>
                  ) : null}
                </li>
              )
            })}
          </ul>
          {h.extras.bakeable ? (
            <p className="mt-3 border-t pt-3 text-[12.5px] text-muted-foreground">
              Extras are reinstalled each time the computer restarts. Baking one adds it to the package list in igor’s folder on {machine}: from then on igor builds its own computer image instead of
              using the prebuilt one.
            </p>
          ) : null}
        </>
      )}
    </Block>
  )
}

function Chores({ h }: { h: ComputerHealth }) {
  const c = h.chores
  const newest = c.backups[0]
  return (
    <Block icon={<Wrench />} title="Upkeep" note="weekly, while nothing is running">
      <dl className="grid gap-x-6 gap-y-2 text-[13.5px] sm:grid-cols-2">
        <div>
          <dt className="text-[12.5px] text-muted-foreground">Tidy (old temp files, caches, images)</dt>
          <dd>{c.lastTidyAt ? formatRelative(c.lastTidyAt) : 'Not yet'}</dd>
        </div>
        <div>
          <dt className="text-[12.5px] text-muted-foreground">Backup of the computer’s home</dt>
          <dd>
            {newest ? (
              <>
                {formatRelative(newest.createdAt)}{' '}
                <span className="text-muted-foreground">
                  · {gb(newest.sizeBytes)} · {c.backups.length} kept
                </span>
              </>
            ) : (
              'Not yet'
            )}
          </dd>
        </div>
      </dl>
      {c.lastError ? <p className="mt-2 text-[12.5px] text-destructive">{c.lastError}</p> : null}
    </Block>
  )
}
