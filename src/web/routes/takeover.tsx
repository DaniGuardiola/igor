import { Tooltip } from '@web/components/ui/tooltip'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from '@tanstack/react-router'
import { Check, ChevronDown, ChevronUp, Hand, Keyboard, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useState } from 'react'
import { toast } from 'sonner'
import type { Takeover } from '@shared/types'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button, buttonVariants } from '@web/components/ui/button'
import { NO_VIEW, VIEW_FRAME } from '@web/components/computer/view'
import { Reconnecting } from '@web/components/shell/reconnecting'
import { Logo } from '@web/components/shell/logo'
import { LoadError } from '@web/components/ui/misc'
import { useThemeColor } from '@web/lib/theme'
import { api, ApiError, humanError } from '@client/api'
import { keys, useAgents, useComputer } from '@client/queries'
import { Splash } from './index-redirect'

/** Full-screen live view for lending a hand (the link sent on Matrix). Built for phones first. */
export function TakeoverPage() {
  const { token } = useParams({ from: '/takeover/$token' })
  const qc = useQueryClient()
  const takeover = useQuery({ queryKey: keys.takeover(token), queryFn: () => api.takeover(token), refetchInterval: 10_000 })
  const computer = useComputer()
  const agents = useAgents()
  const [busy, setBusy] = useState<'done' | 'cant' | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [finished, setFinished] = useState<Takeover['status'] | null>(null)

  const gone = takeover.error instanceof ApiError && takeover.error.status === 404
  useThemeColor(takeover.data && !gone && !finished ? '#0e0e0e' : null)

  if (gone) return <Finished title="This link doesn’t work anymore" body={humanError(takeover.error)} />
  if (!takeover.data && takeover.error)
    return (
      <div className="flex min-h-dvh flex-col justify-center">
        <LoadError text={humanError(takeover.error)} onRetry={takeover.refetch} loading={takeover.isFetching} />
      </div>
    )
  if (!takeover.data) return <Splash />

  const t = takeover.data
  const agent = agents.data?.find((a) => a.id === t.agentId)
  const name = agent?.name ?? 'Your assistant'
  const status = finished ?? t.status

  if (status === 'done' || status === 'cancelled') {
    return (
      <Finished
        title={status === 'done' ? `Thanks. ${name} takes it from here.` : 'This takeover is over'}
        body={status === 'done' ? 'You can close this page.' : `${name} doesn't need your hands anymore.`}
        agent={agent ? { name: agent.name, avatar: agent.avatar, slug: agent.slug } : undefined}
      />
    )
  }

  const finish = async (outcome: 'done' | 'cant') => {
    setBusy(outcome)
    try {
      const updated = await api.finishTakeover(token, outcome)
      qc.setQueryData(keys.takeover(token), updated)
      void qc.invalidateQueries({ queryKey: keys.computer })
      setFinished(updated.status === 'requested' || updated.status === 'active' ? 'done' : updated.status)
    } catch (e) {
      toast.error(humanError(e))
    } finally {
      setBusy(null)
    }
  }

  // The live view lives on its own origin (ComputerStatus.viewUrl, absolute).
  const viewUrl = computer.data?.viewUrl || null

  return (
    <div className="below-lights fixed inset-0 flex flex-col bg-[#0e0e0e]">
      {viewUrl ? (
        <iframe src={viewUrl} title="The assistants' computer" className="min-h-0 w-full flex-1 border-0" {...VIEW_FRAME} />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center text-[14px] text-white/60">
          <p className="max-w-md px-6 text-center">{computer.error ? humanError(computer.error) : computer.data ? NO_VIEW : 'Connecting to the computer…'}</p>
        </div>
      )}
      <Reconnecting className="absolute inset-x-0 bottom-[max(16px,env(safe-area-inset-bottom))]" />
      <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center px-3 pt-[max(10px,env(safe-area-inset-top))]">
        <motion.div
          layout
          initial={{ y: -20, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          className="pointer-events-auto w-full max-w-[560px] overflow-hidden rounded-[22px] border border-white/10 bg-[oklch(0.2_0.004_80/0.88)] text-white shadow-pop backdrop-blur-xl"
        >
          <div className="flex items-center gap-3 px-3 py-2.5">
            <AgentAvatar name={name} src={agent?.avatar} size={30} />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 text-[13.5px] font-semibold">
                <Hand className="size-3.5 text-[oklch(0.78_0.12_50)]" /> {name} needs your hands
              </p>
              {collapsed ? null : <p className="text-[13px] leading-snug text-white/70">{t.reason}</p>}
            </div>
            <Tooltip label={collapsed ? 'Show details' : 'Make smaller'}>
              <button
                type="button"
                aria-label={collapsed ? 'Show details' : 'Make smaller'}
                onClick={() => setCollapsed((c) => !c)}
                className="flex size-8 shrink-0 items-center justify-center rounded-full text-white/60 hover:bg-white/10 hover:text-white"
              >
                {collapsed ? <ChevronDown className="size-4" /> : <ChevronUp className="size-4" />}
              </button>
            </Tooltip>
          </div>
          <AnimatePresence initial={false}>
            {collapsed ? null : (
              <motion.div initial={{ height: 0 }} animate={{ height: 'auto' }} exit={{ height: 0 }} className="overflow-hidden">
                <div className="flex items-center gap-2 border-t border-white/10 px-3 py-2.5">
                  <p className="hidden flex-1 items-center gap-1.5 text-[12px] text-white/55 sm:flex">
                    <Keyboard className="size-3.5" /> Click into the view to type.
                  </p>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-white/80 hover:bg-white/10 hover:text-white max-sm:flex-1"
                    onClick={() => finish('cant')}
                    loading={busy === 'cant'}
                    disabled={!!busy}
                  >
                    {busy === 'cant' ? null : <X />} Can't do it
                  </Button>
                  <Button size="sm" className="bg-white text-[#1a1a19] hover:bg-white/90 max-sm:flex-1" onClick={() => finish('done')} loading={busy === 'done'} disabled={!!busy}>
                    {busy === 'done' ? null : <Check strokeWidth={2.5} />} Done
                  </Button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      </div>
    </div>
  )
}

function Finished({ title, body, agent }: { title: string; body: string; agent?: { name: string; avatar: string | null; slug: string } }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-background px-6 text-center">
      {agent ? <AgentAvatar name={agent.name} src={agent.avatar} size={56} /> : <Logo className="size-12" />}
      <div>
        <h1 className="text-[22px] font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-[15px] text-muted-foreground">{body}</p>
      </div>
      {agent ? (
        <Link to="/a/$slug" params={{ slug: agent.slug }} className={buttonVariants({ variant: 'outline' })}>
          Back to {agent.name}
        </Link>
      ) : (
        <Link to="/" className={buttonVariants({ variant: 'outline' })}>
          Open igor
        </Link>
      )}
    </div>
  )
}
