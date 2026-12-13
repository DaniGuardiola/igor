import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useCanGoBack, useParams, useRouter } from '@tanstack/react-router'
import { motion } from 'motion/react'
import { useEffect, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { Agent, Takeover } from '@shared/types'
import { ComputerSetupCard } from '@web/components/computer/computer-setup'
import { LiveView, NoView, useAboveKeyboard } from '@web/components/computer/view'
import { AgentAvatar } from '@web/components/ui/avatar'
import { Button, buttonVariants } from '@web/components/ui/button'
import { Reconnecting } from '@web/components/shell/reconnecting'
import { LoadError } from '@web/components/ui/misc'
import { api, ApiError, humanError } from '@client/api'
import { cn } from '@client/format'
import { keys, useAgents, useComputer } from '@client/queries'
import { isPhoneApp } from '@web/lib/phone'
import { Splash } from './index-redirect'

/** The computer's screen to lend an assistant a hand: from the chat, or from a link sent elsewhere. Made for phones first. */
export function TakeoverPage() {
  const { token } = useParams({ from: '/takeover/$token' })
  const takeover = useQuery({ queryKey: keys.takeover(token), queryFn: () => api.takeover(token), refetchInterval: 10_000 })
  const agents = useAgents()
  const [answered, setAnswered] = useState<'done' | 'cant' | null>(null)
  const t = takeover.data
  const agent = agents.data?.find((a) => a.id === t?.agentId)
  const name = agent?.name ?? 'Your assistant'

  if (answered) return <Answered how={answered} name={name} agent={agent} />
  if (!t)
    return !takeover.error ? (
      <Splash />
    ) : takeover.error instanceof ApiError && takeover.error.status === 404 ? (
      <Ending title="This link doesn’t work anymore" />
    ) : (
      <LoadError text={humanError(takeover.error)} onRetry={() => void takeover.refetch()} loading={takeover.isFetching} className="h-dvh justify-center" />
    )
  if (t.status === 'done' || t.status === 'cancelled') return <Ending title={`${name} doesn’t need you here anymore`} agent={agent} />
  return <AtTheComputer takeover={t} token={token} name={name} agent={agent} onAnswered={setAnswered} />
}

function AtTheComputer({ takeover: t, token, name, agent, onAnswered }: { takeover: Takeover; token: string; name: string; agent: Agent | undefined; onAnswered: (how: 'done' | 'cant') => void }) {
  const qc = useQueryClient()
  const { data: c, error, refetch, isFetching } = useComputer(5_000)
  const [busy, setBusy] = useState<'done' | 'cant' | null>(null)
  const [whole, setWhole] = useState(false)
  const aboveKeyboard = useAboveKeyboard()
  const viewUrl = c?.state === 'running' ? c.viewUrl : null

  const finish = async (how: 'done' | 'cant') => {
    setBusy(how)
    try {
      qc.setQueryData(keys.takeover(token), await api.finishTakeover(token, how))
      void qc.invalidateQueries({ queryKey: keys.computer })
      onAnswered(how)
    } catch (e) {
      toast.error(humanError(e))
      setBusy(null)
    }
  }

  return (
    // the bar is where the hand is: below for a thumb, above with a mouse
    <div className="below-lights fixed inset-0 flex flex-col bg-background pointer-coarse:flex-col-reverse" style={aboveKeyboard}>
      <div className="flex shrink-0 items-center gap-2 border-y border-t-transparent bg-background px-3 py-2 pointer-coarse:border-t-border pointer-coarse:border-b-transparent pointer-coarse:pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <button
          type="button"
          aria-expanded={whole}
          onClick={() => setWhole(!whole)}
          className="flex min-h-9 min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left text-[13.5px] leading-snug outline-none focus-visible:ring-[3px] focus-visible:ring-ring pointer-coarse:min-h-11"
        >
          <AgentAvatar name={name} src={agent?.avatar} colorOf={agent?.folder} size={28} />
          <span className={cn('min-w-0 flex-1', whole ? 'max-h-[30dvh] overflow-y-auto break-words' : 'truncate')}>{t.reason}</span>
        </button>
        <Button variant="ghost" onClick={() => void finish('cant')} loading={busy === 'cant'} disabled={!!busy} className="shrink-0 text-muted-foreground pointer-coarse:h-11">
          Can’t
        </Button>
        <Button onClick={() => void finish('done')} loading={busy === 'done'} disabled={!!busy} className="shrink-0 pointer-coarse:h-11">
          Done
        </Button>
      </div>
      <div className={cn('relative min-h-0 flex-1 pointer-coarse:mt-[env(safe-area-inset-top)]', viewUrl && 'bg-[#101010]')}>
        {viewUrl ? (
          <LiveView url={viewUrl} />
        ) : c?.state === 'running' ? (
          <NoView status={c} />
        ) : c ? (
          <div className="flex h-full items-center justify-center px-4">
            <ComputerSetupCard status={c} className="w-full max-w-sm" />
          </div>
        ) : error ? (
          <LoadError text={humanError(error)} onRetry={() => void refetch()} loading={isFetching} className="h-full justify-center" />
        ) : null}
        <Reconnecting className="absolute inset-x-0 bottom-4" />
      </div>
    </div>
  )
}

/** Thanks, and back to where you came from: in the phone app that's the chat. A link from elsewhere ends here. */
function Answered({ how, name, agent }: { how: 'done' | 'cant'; name: string; agent: Agent | undefined }) {
  const router = useRouter()
  const canGoBack = useCanGoBack()
  // only as it was when the page opened: going back changes it
  const [back] = useState(canGoBack)
  const chat = isPhoneApp && agent ? `/a/${encodeURIComponent(agent.slug)}` : null
  const leaves = back || !!chat
  useEffect(() => {
    if (!leaves) return
    const t = setTimeout(() => (chat ? location.assign(chat) : router.history.back()), how === 'done' ? 1_500 : 0)
    return () => clearTimeout(t)
  }, [leaves, chat, how, router])
  if (leaves && how === 'cant') return null
  return (
    <Ending title={leaves ? undefined : how === 'done' ? `Thanks. ${name} takes it from here.` : `Alright. ${name} knows.`} agent={agent}>
      {how === 'done' ? (
        <svg viewBox="0 0 64 64" className="size-16 text-success" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="Done">
          <motion.circle cx="32" cy="32" r="28" strokeWidth="3" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.25, ease: 'easeOut' }} />
          <motion.path
            d="M21 33l8 8 15-17"
            strokeWidth="4"
            initial={{ pathLength: 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ duration: 0.25, delay: 0.2, ease: 'easeOut' }}
          />
        </svg>
      ) : undefined}
    </Ending>
  )
}

function Ending({ title, agent, children }: { title?: string; agent?: Agent; children?: ReactNode }) {
  return (
    <div role="status" className="flex min-h-dvh flex-col items-center justify-center gap-5 bg-background px-6 text-center">
      {children ?? (agent ? <AgentAvatar name={agent.name} src={agent.avatar} colorOf={agent.folder} size={56} /> : null)}
      {title ? (
        <>
          <h1 className="text-[22px] font-semibold tracking-tight text-balance">{title}</h1>
          {agent ? (
            <Link to="/a/$slug" params={{ slug: agent.slug }} className={buttonVariants({ variant: 'outline' })}>
              Open the chat
            </Link>
          ) : (
            <Link to="/" className={buttonVariants({ variant: 'outline' })}>
              Open igor
            </Link>
          )}
        </>
      ) : null}
    </div>
  )
}
