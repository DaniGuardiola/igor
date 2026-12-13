// Health: what there is to do, then memory, disk and who is running. The rest is for whoever looks for it.
import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Cpu, HardDrive, Layers, PackagePlus, Sparkles, Users, Wrench } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { ComputerHealth, ComputerStatus, HealthDisk, InstalledExtra } from '@shared/types'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button } from '@web/components/ui/button'
import { Confirm } from '@web/components/ui/dialog'
import { LoadError, Skeleton } from '@web/components/ui/misc'
import { Dot, Pill } from '@web/components/ui/pill'
import { api, humanError } from '@client/api'
import { keys, useAgents, useComputer, useComputerHealth, useMachine } from '@client/queries'
import { cn, formatRelative } from '@client/format'
import { ComputerSetupCard } from './computer-setup'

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
  const [more, setMore] = useState(false)
  const h = health.data
  const c = computer.data
  if (health.isLoading) return <Skeleton className="mx-auto h-40 w-full max-w-[720px] rounded-2xl" />
  if (!h) return <LoadError text={humanError(health.error)} onRetry={() => void health.refetch()} loading={health.isFetching} className="h-full justify-center" />
  return (
    <div className="h-full overflow-y-auto scrollbar-thin">
      <div className="mx-auto w-full max-w-[720px] space-y-6 pb-8">
        {c && c.state !== 'running' ? <ComputerSetupCard status={c} /> : null}
        {c?.state === 'running' && c.detail ? <Line tone="warning">{c.detail}</Line> : null}
        {h.state === 'running' ? <Update h={h} /> : null}
        {c?.state === 'running' && c.vm?.restartNeeded ? <NewSettings changes={c.vm.changes} /> : null}
        {h.memory ? (
          <Block icon={<Cpu />} title="Memory">
            <Meter
              used={h.memory.currentBytes}
              total={h.memory.maxBytes}
              peak={h.memory.peakBytes}
              label={`${gb(h.memory.currentBytes)} of ${gb(h.memory.maxBytes, 0)}`}
              detail={h.chromeRssBytes ? `Chrome ${gb(h.chromeRssBytes)}` : null}
              warn={!!h.memory.maxBytes && h.memory.currentBytes / h.memory.maxBytes > 0.9}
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
        <section>
          <button
            type="button"
            onClick={() => setMore(!more)}
            aria-expanded={more}
            className="flex min-h-9 items-center gap-1.5 rounded-lg px-1 text-[14px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring pointer-coarse:min-h-11"
          >
            Advanced <ChevronDown className={cn('size-4 transition-transform motion-reduce:transition-none', more && 'rotate-180')} />
          </button>
          <AnimatePresence initial={false}>
            {more ? (
              <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }} className="overflow-hidden">
                <div className="space-y-6 pt-4">
                  <LongLived h={h} />
                  <Software h={h} />
                  {h.generatedAt ? <Extras h={h} /> : null}
                  <Chores h={h} />
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </section>
      </div>
    </div>
  )
}

function Line({ tone, children, action }: { tone: 'warning' | 'brand'; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-13 items-center gap-3 rounded-2xl border bg-card px-4 py-2 shadow-soft" role="status">
      <Dot tone={tone} className="shrink-0" />
      <div className="min-w-0 flex-1 text-[14.5px] leading-snug">{children}</div>
      {action}
    </div>
  )
}

/** Something that restarts the computer. */
function useRestarting(restart: () => Promise<ComputerStatus>) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const start = async () => {
    setBusy(true)
    try {
      qc.setQueryData(keys.computer, await restart())
      void qc.invalidateQueries({ queryKey: keys.computerHealth })
      return true
    } catch (e) {
      toast.error(humanError(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, start }
}

/** Its settings were changed (settings.json), and it only takes them with a restart. */
function NewSettings({ changes }: { changes: string[] }) {
  const { busy, start } = useRestarting(api.applyComputerVmConfig)
  return (
    <Line
      tone="brand"
      action={
        <Button variant="outline" size="sm" onClick={() => void start()} loading={busy}>
          Restart
        </Button>
      }
    >
      New settings are ready
      {changes.map((c) => (
        <span key={c} className="block text-[13px] text-muted-foreground first-letter:uppercase">
          {c}
        </span>
      ))}
    </Line>
  )
}

/** What there is about the computer's software, when there is something. */
function Update({ h }: { h: ComputerHealth }) {
  const { busy, start } = useRestarting(api.updateComputer)
  const img = h.image
  if (img?.updateReady)
    return (
      <Line
        tone="brand"
        action={
          h.canUpdateNow ? (
            <Button size="sm" onClick={() => void start()} loading={busy}>
              Update now
            </Button>
          ) : null
        }
      >
        An update is ready
        {!h.canUpdateNow && img.waitingFor ? <span className="block text-[13px] text-muted-foreground">Waits while {img.waitingFor}</span> : null}
      </Line>
    )
  if (img?.error && img.phase === 'idle')
    return (
      <Line tone="warning">
        The update failed
        <span className="block text-[13px] text-muted-foreground">{img.error}</span>
      </Line>
    )
  return null
}

function Block({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-center gap-2 px-1">
        <span className="text-muted-foreground [&_svg]:size-4">{icon}</span>
        <h3 className="shrink-0 text-[14px] font-semibold tracking-tight whitespace-nowrap">{title}</h3>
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
          <Meter used={d.usedBytes} total={Math.max(CACHE_SOFT_BYTES, d.usedBytes)} label={`${gb(d.usedBytes)} used`} warn={d.warn} />
        ) : (
          <Meter used={d.usedBytes} total={d.sizeBytes} label={`${gb(d.freeBytes)} free`} detail={`of ${gb(d.sizeBytes, 0)}`} warn={d.warn} />
        )}
      </div>
      {d.id === 'cache' ? (
        <>
          <Button variant="outline" size="xs" onClick={() => setConfirm(true)} disabled={d.usedBytes === 0}>
            Clear
          </Button>
          <Confirm
            open={confirm}
            onOpenChange={setConfirm}
            title="Clear the caches?"
            description={`Frees about ${gb(d.usedBytes)}. The next install is a little slower.`}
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
    <Block icon={<Users />} title="Assistants running">
      {h.sessions.length === 0 ? (
        <p className="text-[13.5px] text-muted-foreground">None right now</p>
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
                  Stop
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
    <Block icon={<Layers />} title="Running in the background">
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
              Stop
            </Button>
          </li>
        ))}
      </ul>
      <Confirm
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Stop ${p?.name ?? 'this'}?`}
        description="An assistant may have started it on purpose. It won’t come back by itself."
        confirmLabel="Stop it"
        destructive
        loading={busy}
        onConfirm={stop}
      />
    </Block>
  )
}

function Software({ h }: { h: ComputerHealth }) {
  const { busy, start } = useRestarting(api.rollbackComputer)
  const [asking, setAsking] = useState(false)
  const img = h.image
  if (!img) return null
  return (
    <Block icon={<Sparkles />} title="Software">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-medium">{img.phase !== 'idle' ? 'Getting an update' : img.updateReady ? 'An update is ready' : 'Up to date'}</p>
          <p className="text-[12.5px] break-words text-muted-foreground">
            {img.phase !== 'idle' && img.progress ? `${img.progress} · ` : null}
            <span className="font-mono">{img.current?.split(':').pop() ?? '–'}</span>
          </p>
        </div>
        {img.previous ? (
          <Button variant="outline" size="sm" onClick={() => setAsking(true)}>
            Go back
          </Button>
        ) : null}
      </div>
      {img.notice ? <p className="mt-2 text-[12.5px] text-muted-foreground">{img.notice}</p> : null}
      <Confirm
        open={asking}
        onOpenChange={setAsking}
        title="Go back to the previous version?"
        description="The computer restarts with the software it had before. Files, sign-ins and installs stay."
        confirmLabel="Go back"
        loading={busy}
        onConfirm={() => void start().then((ok) => ok && setAsking(false))}
      />
    </Block>
  )
}

const EXTRA_KIND: Record<InstalledExtra['kind'], string> = { apt: 'System package', uv: 'Python tool', npm: 'Node tool', pipx: 'Python tool', bin: 'Program' }

function Extras({ h }: { h: ComputerHealth }) {
  const machine = useMachine()
  const qc = useQueryClient()
  const [asking, setAsking] = useState<InstalledExtra | null>(null)
  const [baking, setBaking] = useState(false)
  const items = h.extras.items
  const bake = async (x: InstalledExtra) => {
    setBaking(true)
    try {
      const r = await api.bakeExtra(x.kind, x.name)
      toast.success(r.note, { duration: 9000 })
      setAsking(null)
      void qc.invalidateQueries({ queryKey: keys.computerHealth })
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBaking(false)
    }
  }
  return (
    <Block icon={<PackagePlus />} title="Installed extras">
      {items.length === 0 ? (
        <p className="text-[13.5px] text-muted-foreground">None</p>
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
                    <Button variant="outline" size="xs" onClick={() => setAsking(x)}>
                      Bake into image
                    </Button>
                  ) : null}
                </li>
              )
            })}
          </ul>
          <Confirm
            open={!!asking}
            onOpenChange={(o) => !o && setAsking(null)}
            title={`Bake ${asking?.name ?? 'it'} into the image?`}
            description={`It’s added to the package list in igor’s folder on ${machine}. From then on igor builds its own computer image there instead of using the prebuilt one.`}
            confirmLabel="Bake"
            loading={baking}
            onConfirm={() => asking && void bake(asking)}
          />
        </>
      )}
    </Block>
  )
}

function Chores({ h }: { h: ComputerHealth }) {
  const c = h.chores
  const newest = c.backups[0]
  return (
    <Block icon={<Wrench />} title="Upkeep">
      <dl className="grid gap-x-6 gap-y-2 text-[13.5px] sm:grid-cols-2">
        <div>
          <dt className="text-[12.5px] text-muted-foreground">Tidied</dt>
          <dd>{c.lastTidyAt ? formatRelative(c.lastTidyAt) : 'Not yet'}</dd>
        </div>
        <div>
          <dt className="text-[12.5px] text-muted-foreground">Backed up</dt>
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
