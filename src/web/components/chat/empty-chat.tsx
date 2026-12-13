import { motion } from 'motion/react'
import { useState } from 'react'
import type { Agent, BrainStatus } from '@shared/types'
import { useBrains } from '@client/queries'
import { cn } from '@client/format'
import { suggestionsFor } from '@client/suggestions'
import { ComputerSetupCard } from '../computer/computer-setup'
import { useComputerSetup } from '@client/computer'
import { ProviderDialog } from '../setup/connect-provider'
import { AgentAvatar } from '../ui/avatar'
import { Button } from '../ui/button'

interface AskProps {
  agent: Agent
  onSend: (text: string) => void
  /** puts it in the box, to go on from there */
  onType: (text: string) => void
}

/** Whose chat this is, while nobody has said anything: the assistant does, as soon as it can. */
export function EmptyChat(props: AskProps) {
  const { agent } = props
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="flex min-h-[55dvh] flex-col items-center justify-center px-2 text-center">
      <AgentAvatar name={agent.name} src={agent.avatar} colorOf={agent.folder} size={64} />
      <h2 className="mt-4 max-w-full truncate text-[22px] font-semibold tracking-tight">{agent.name}</h2>
      <Missing agent={agent} />
      <Suggestions {...props} className="mt-6 justify-center" />
    </motion.div>
  )
}

/** First things to ask, once there is somebody to answer. */
export function Suggestions({ agent, onSend, onType, className }: AskProps & { className?: string }) {
  const ready = useBrains().data?.find((b) => b.id === agent.brain)?.state === 'ready'
  // once they were waited for, their hello is about to come, and takes this place
  const [waited] = useState(!ready)
  if (!ready) return null
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: waited ? 1.5 : 0 }} className={cn('flex flex-wrap gap-2', className)}>
      {suggestionsFor(agent).map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => (s.endsWith('…') ? onType(s.slice(0, -1)) : onSend(s))}
          className="rounded-full border bg-card px-4 py-2 text-left text-[14px] shadow-soft transition-[border-color,box-shadow] outline-none hover:border-border-strong hover:shadow-float focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          {s}
        </button>
      ))}
    </motion.div>
  )
}

/** The one thing its provider still needs: the computer's first start, or a sign-in. */
function Missing({ agent }: { agent: Agent }) {
  const brain = useBrains().data?.find((b) => b.id === agent.brain)
  const computer = useComputerSetup()
  if (!brain || brain.state === 'ready') return null
  if (brain.state === 'waiting' && computer && computer.state !== 'running')
    return (
      <div className="mt-6 w-full max-w-md text-left">
        <ComputerSetupCard status={computer} />
      </div>
    )
  if (brain.state === 'signed_out') return <Connect brain={brain} />
  return <p className="mt-5 max-w-sm text-[14px] text-balance text-muted-foreground">{brain.detail ?? `${brain.name} isn’t answering right now.`}</p>
}

function Connect({ brain }: { brain: BrainStatus }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button size="lg" className="mt-6" onClick={() => setOpen(true)}>
        Connect {brain.name}
      </Button>
      {open ? <ProviderDialog brain={brain} onClose={() => setOpen(false)} /> : null}
    </>
  )
}
