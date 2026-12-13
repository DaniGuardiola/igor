import { useState } from 'react'
import type { Approval, ToolEffect } from '@shared/types'
import { cn } from '@client/format'
import { Appear, Button, Icon, Press, Scroll, Text, View } from '@ui'
import { Check, ChevronDown, ShieldQuestion, X } from '@ui/icons'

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
      <View className="flex-row items-center gap-2">
        <View className={cn('size-4 items-center justify-center rounded-full', ok ? 'bg-success-soft' : 'bg-muted')}>
          <Icon of={ok ? Check : X} className={cn('size-2.5', ok ? 'text-success' : 'text-subtle-foreground')} strokeWidth={3} />
        </View>
        <Text className="shrink truncate text-[13px] text-muted-foreground">
          {approval.status === 'expired' ? 'No answer, so it didn’t' : ok ? 'You said yes' : 'You said no'}
          {' · '}
          <Text className="text-subtle-foreground">
            {approval.title}
            {approval.resolvedVia && VIA[approval.resolvedVia] ? ` · ${VIA[approval.resolvedVia]}` : ''}
          </Text>
        </Text>
      </View>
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
    <Appear role="group" label="Needs your OK" className="overflow-hidden rounded-2xl border border-warning/35 bg-card shadow-float">
      <View className="flex-row items-start gap-3 px-4 pt-3.5">
        <View className="mt-0.5 size-8 shrink-0 items-center justify-center rounded-full bg-warning-soft">
          <Icon of={ShieldQuestion} className="size-4 text-warning-foreground" />
        </View>
        <View className="min-w-0 flex-1">
          <Text className="text-[12px] font-medium tracking-wide text-warning-foreground uppercase">Needs your OK · {EFFECT[approval.effect]}</Text>
          <Text className="mt-0.5 text-[15px] leading-snug font-medium">{approval.title}</Text>
        </View>
      </View>
      {approval.detail ? (
        <View className="pt-2 pr-4 pl-15">
          <Press onPress={() => setOpen((o) => !o)} expanded={open} className="group flex-row items-center gap-1 self-start">
            <Text className="text-[12.5px] text-muted-foreground group-hover:text-foreground">{open ? 'Hide details' : 'Show details'}</Text>
            <View className={cn('transition-transform', open && 'rotate-180')}>
              <Icon of={ChevronDown} className="size-3.5 text-muted-foreground group-hover:text-foreground" strokeWidth={2} />
            </View>
          </Press>
          {open ? (
            <Scroll className="mt-2 max-h-72 rounded-xl bg-muted/80 p-3">
              <Text className="text-[13.5px] leading-relaxed break-words whitespace-pre-wrap text-foreground/85">{approval.detail}</Text>
            </Scroll>
          ) : null}
        </View>
      ) : null}
      <View className="mt-3 flex-row items-center justify-end gap-2 border-t border-border/70 bg-muted/30 px-3 py-2.5">
        <Button variant="ghost" size="sm" onPress={() => resolve(false)} loading={busy === 'no'} disabled={!!busy}>
          Don't
        </Button>
        <Button size="sm" icon={Check} onPress={() => resolve(true)} loading={busy === 'yes'} disabled={!!busy}>
          Yes, go ahead
        </Button>
      </View>
    </Appear>
  )
}
