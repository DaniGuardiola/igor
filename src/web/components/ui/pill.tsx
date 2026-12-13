import type { ReactNode } from 'react'
import { cn } from '@client/format'
import { tones, type Tone } from '@screens/look'

export type { Tone }

export function Pill({ tone = 'neutral', dot, pulse, children, className }: { tone?: Tone; dot?: boolean; pulse?: boolean; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap', tones[tone].box, tones[tone].text, className)}>
      {dot ? <span className={cn('size-1.5 rounded-full', tones[tone].dot, pulse && 'animate-pulse-dot')} /> : null}
      {children}
    </span>
  )
}

export function Dot({ tone, pulse, className }: { tone: Tone; pulse?: boolean; className?: string }) {
  return <span className={cn('inline-block size-2 rounded-full', tones[tone].dot, pulse && 'animate-pulse-dot', className)} />
}
