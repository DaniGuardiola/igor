import { Link } from '@tanstack/react-router'
import { Hand, MonitorCheck } from 'lucide-react'
import { motion } from 'motion/react'
import type { Takeover } from '@shared/types'
import { buttonVariants } from '../ui/button'

/** "Needs your hands": the agent hit a captcha / login / 2FA and wants a human on its computer. */
export function TakeoverCard({ takeover, agentName }: { takeover: Takeover; agentName: string }) {
  const token = takeover.url.split('/').filter(Boolean).pop() ?? takeover.id
  if (takeover.status === 'done' || takeover.status === 'cancelled') {
    return (
      <div className="my-1.5 flex items-center gap-2 text-[13px] text-muted-foreground">
        <MonitorCheck className="size-4" strokeWidth={1.75} />
        {takeover.status === 'done' ? 'You lent a hand on the computer' : 'Takeover cancelled'}
      </div>
    )
  }
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className="my-3 flex flex-col gap-3 rounded-2xl border border-brand/30 bg-brand-soft/60 p-4 sm:flex-row sm:items-center"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand text-white">
          <Hand className="size-[18px]" strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-medium">{agentName} needs your hands</p>
          <p className="mt-0.5 text-[14px] text-muted-foreground">{takeover.reason}</p>
        </div>
      </div>
      <Link to="/takeover/$token" params={{ token }} className={buttonVariants({ variant: 'brand', size: 'md', className: 'shrink-0' })}>
        Open the computer
      </Link>
    </motion.div>
  )
}
