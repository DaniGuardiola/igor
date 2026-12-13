import { Sparkles } from 'lucide-react'
import { cn, hash, initials } from '@client/format'

interface AgentAvatarProps {
  name: string
  src?: string | null
  size?: number
  className?: string
  /** the name its colour comes from, while that isn't this one: '' has none yet */
  colorOf?: string
  /** small status dot in the corner */
  status?: 'idle' | keyof typeof DOT | null
}

const DOT = {
  working: { label: 'Working', look: 'animate-pulse-dot bg-brand' },
  approval: { label: 'Needs your OK', look: 'bg-warning' },
  hands: { label: 'Needs your hands', look: 'bg-warning' },
}

const HUE = 'bg-[oklch(0.9_0.05_var(--av-h))] text-[oklch(0.42_0.09_var(--av-h))] dark:bg-[oklch(0.34_0.06_var(--av-h))] dark:text-[oklch(0.9_0.06_var(--av-h))]'

/** The agent's picture, or a soft monogram whose color comes from the name (a sparkle while it has none). */
export function AgentAvatar({ name, src, size = 32, className, colorOf = name, status }: AgentAvatarProps) {
  const hue = hash(colorOf.toLowerCase()) % 360
  const style = {
    width: size,
    height: size,
    fontSize: Math.round(size * 0.42),
    '--av-h': hue,
  } as React.CSSProperties
  return (
    <span className={cn('relative inline-flex shrink-0', className)} style={{ width: size, height: size }}>
      {src ? (
        <img src={src} alt="" className="size-full rounded-full object-cover ring-1 ring-black/5 dark:ring-white/10" />
      ) : !name.trim() ? (
        // the form for a new one
        <span aria-hidden="true" className="inline-flex size-full items-center justify-center rounded-full border-[1.5px] border-dashed border-brand/45 bg-brand-soft text-brand-text">
          <Sparkles style={{ width: Math.round(size * 0.44), height: Math.round(size * 0.44) }} strokeWidth={1.75} />
        </span>
      ) : (
        <span
          aria-hidden="true"
          style={style}
          className={cn(
            'inline-flex items-center justify-center rounded-full font-semibold tracking-tight ring-1 ring-black/5 transition-colors duration-300 dark:ring-white/10',
            colorOf.trim() ? HUE : 'bg-brand-soft text-brand-text',
          )}
        >
          {initials(name)}
        </span>
      )}
      {status && status !== 'idle' ? (
        <span
          role="img"
          aria-label={DOT[status].label}
          className={cn('absolute -right-0.5 -bottom-0.5 rounded-full ring-2 ring-background away:animate-none away:grayscale', size >= 40 ? 'size-3' : 'size-2.5', DOT[status].look)}
        />
      ) : null}
    </span>
  )
}
