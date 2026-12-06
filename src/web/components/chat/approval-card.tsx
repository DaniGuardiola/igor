import { Check, ChevronDown, ShieldQuestion, X } from 'lucide-react'
import { motion } from 'motion/react'
import { useState } from 'react'
import type { Approval, ToolEffect } from '@shared/types'
import { cn } from '@web/lib/utils'
import { Button } from '../ui/button'

const EFFECT: Record<ToolEffect, string> = {
  read: 'Looks something up',
  write: 'Changes something of yours',
  external: 'Speaks for you',
  money: 'Spends money',
  destructive: "Can't be undone",
}

const VIA: Record<string, string> = { matrix: 'on Matrix' }

/** Inline "may I?" card. Resolved approvals shrink to one quiet line. */
export function ApprovalCard({ approval, onResolve }: { approval: Approval; onResolve: (approved: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState<'yes' | 'no' | null>(null)
  const [open, setOpen] = useState(approval.effect === 'external' || approval.effect === 'money')

  if (approval.status !== 'pending') {
    const ok = approval.status === 'approved'
    return (
      <div className="my-1.5 flex items-center gap-2 text-[13px] text-muted-foreground">
        <span
          className={cn(
            'flex size-4 items-center justify-center rounded-full',
            ok ? 'bg-success-soft text-success' : 'bg-muted text-subtle-foreground',
          )}
        >
          {ok ? <Check className="size-2.5" strokeWidth={3} /> : <X className="size-2.5" strokeWidth={3} />}
        </span>
        <span className="truncate">
          {approval.status === 'expired' ? 'No answer, so it didn’t' : ok ? 'You said yes' : 'You said no'}
          {' · '}
          <span className="text-subtle-foreground">{approval.title}</span>
          {approval.resolvedVia && VIA[approval.resolvedVia] ? (
            <span className="text-subtle-foreground"> · {VIA[approval.resolvedVia]}</span>
          ) : null}
        </span>
      </div>
    )
  }

  const resolve = async (yes: boolean) => {
    setBusy(yes ? 'yes' : 'no')
    try {
      await onResolve(yes)
    } finally {
      setBusy(null)
    }
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className="my-3 overflow-hidden rounded-2xl border border-warning/35 bg-card shadow-float"
      role="group"
      aria-label="Needs your OK"
    >
      <div className="flex items-start gap-3 px-4 pt-3.5">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-warning-soft text-warning-foreground">
          <ShieldQuestion className="size-4" strokeWidth={1.75} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-medium tracking-wide text-warning-foreground uppercase">
            Needs your OK · {EFFECT[approval.effect]}
          </p>
          <p className="mt-0.5 text-[15px] leading-snug font-medium">{approval.title}</p>
        </div>
      </div>
      {approval.detail ? (
        <div className="px-4 pt-2">
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="ml-11 flex items-center gap-1 text-[12.5px] text-muted-foreground hover:text-foreground"
          >
            {open ? 'Hide details' : 'Show details'}
            <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
          </button>
          {open ? (
            <pre className="mt-2 ml-11 max-h-72 overflow-auto rounded-xl bg-muted/80 p-3 font-sans text-[13.5px] leading-relaxed break-words whitespace-pre-wrap text-foreground/85 scrollbar-thin">
              {approval.detail}
            </pre>
          ) : null}
        </div>
      ) : null}
      <div className="mt-3 flex items-center justify-end gap-2 border-t border-border/70 bg-muted/30 px-3 py-2.5">
        <Button variant="ghost" size="sm" onClick={() => resolve(false)} loading={busy === 'no'} disabled={!!busy}>
          Don't
        </Button>
        <Button variant="primary" size="sm" onClick={() => resolve(true)} loading={busy === 'yes'} disabled={!!busy}>
          <Check strokeWidth={2.25} /> Yes, go ahead
        </Button>
      </div>
    </motion.div>
  )
}
