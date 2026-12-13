import type { ReactNode } from 'react'
import { cn } from '@client/format'
import { tones, type Tone } from '@screens/look'

export type { Tone }

/** nobody knows while igor can't be reached */
const OLD = 'transition-[filter] duration-300 away:grayscale'
const PULSE = 'animate-pulse-dot away:animate-none'

export function Pill({ tone = 'neutral', dot, pulse, children, className }: { tone?: Tone; dot?: boolean; pulse?: boolean; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap', tones[tone].box, tones[tone].text, dot && OLD, className)}>
      {dot ? <span className={cn('size-1.5 rounded-full', tones[tone].dot, pulse && PULSE)} /> : null}
      {children}
    </span>
  )
}

export function Dot({ tone, pulse, className, label }: { tone: Tone; pulse?: boolean; className?: string; label?: string }) {
  return <span {...(label && { role: 'img', 'aria-label': label })} className={cn('inline-block size-2 shrink-0 rounded-full', tones[tone].dot, pulse && PULSE, OLD, 'away:opacity-50', className)} />
}
