import { Link } from '@tanstack/react-router'
import { motion } from 'motion/react'
import type { Agent } from '@shared/types'
import { useBrains } from '@client/queries'
import { suggestionsFor } from '@client/suggestions'
import { ComputerSetupCard, useComputerSetup } from '../computer/computer-setup'
import { AgentAvatar } from '../ui/avatar'

export function EmptyChat({ agent, onPick }: { agent: Agent; onPick: (text: string) => void }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="flex min-h-[55dvh] flex-col items-center justify-center px-2 text-center">
      <AgentAvatar name={agent.name} src={agent.avatar} size={64} />
      <h2 className="mt-4 text-[22px] font-semibold tracking-tight">Hi, I'm {agent.name}.</h2>
      <p className="mt-1 max-w-sm text-[15px] text-muted-foreground">{agent.description}</p>
      <BrainNotice agent={agent} />
      <div className="mt-7 flex w-full max-w-md flex-col gap-2">
        {suggestionsFor(agent).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => onPick(s)}
            className="rounded-2xl border bg-card px-4 py-3 text-left text-[14.5px] shadow-soft transition-all hover:-translate-y-px hover:border-border-strong hover:shadow-float"
          >
            {s}
          </button>
        ))}
      </div>
    </motion.div>
  )
}

/** When its provider can't answer yet: the computer's first start, or a sign-in. */
function BrainNotice({ agent }: { agent: Agent }) {
  const brains = useBrains()
  const brain = brains.data?.find((b) => b.id === agent.brain)
  const computer = useComputerSetup()
  if (!brain || brain.state === 'ready' || brain.state === 'rate_limited') return null
  if (brain.state === 'waiting' && computer && computer.state !== 'running')
    return (
      <div className="mt-6 w-full max-w-md text-left">
        <ComputerSetupCard status={computer} />
      </div>
    )
  return (
    <p className="mt-4 max-w-sm rounded-xl bg-warning-soft px-3 py-2 text-[13.5px] text-warning-foreground">
      {brain.state === 'signed_out' ? `${brain.name} isn’t connected.` : (brain.detail ?? `${brain.name} isn’t answering right now.`)}{' '}
      <Link to="/settings/$section" params={{ section: 'brains' }} className="font-medium underline underline-offset-2">
        {brain.state === 'signed_out' ? 'Connect it' : 'Open Settings'}
      </Link>
    </p>
  )
}
