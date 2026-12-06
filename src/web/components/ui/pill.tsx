import type { ReactNode } from 'react'
import { cn } from '@web/lib/utils'

export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'brand'

const tones: Record<Tone, string> = {
  neutral: 'bg-muted text-muted-foreground',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning-foreground',
  danger: 'bg-destructive-soft text-destructive',
  brand: 'bg-brand-soft text-brand',
}

const dots: Record<Tone, string> = {
  neutral: 'bg-subtle-foreground',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-destructive',
  brand: 'bg-brand',
}

export function Pill({
  tone = 'neutral',
  dot,
  pulse,
  children,
  className,
}: {
  tone?: Tone
  dot?: boolean
  pulse?: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap',
        tones[tone],
        className,
      )}
    >
      {dot ? <span className={cn('size-1.5 rounded-full', dots[tone], pulse && 'animate-pulse-dot')} /> : null}
      {children}
    </span>
  )
}

export function Dot({ tone, pulse, className }: { tone: Tone; pulse?: boolean; className?: string }) {
  return <span className={cn('inline-block size-2 rounded-full', dots[tone], pulse && 'animate-pulse-dot', className)} />
}
