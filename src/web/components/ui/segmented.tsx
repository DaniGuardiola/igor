import { motion } from 'motion/react'
import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import { cn } from '@client/format'
import type { IconType } from './index'

interface SegmentedProps<T extends string> {
  value: T
  onChange: (value: T) => void
  options: { value: T; label: string; icon?: IconType }[]
  label: string
  /** 'tabs': each shows its own part of the page, the element with the id `panel` */
  kind?: 'choice' | 'tabs'
  panel?: string
  /** only the icons where the labels don't fit */
  compact?: boolean
  className?: string
}

/** What the tab of a part is called, for its panel's aria-labelledby. */
export const tabId = (panel: string, value: string) => `${panel}-${value}`

/** Two to four things side by side, and one of them is it. One stop for Tab; the arrows go from one to the next. */
export function Segmented<T extends string>({ value, onChange, options, label, kind = 'choice', panel, compact, className }: SegmentedProps<T>) {
  const box = useRef<HTMLDivElement>(null)
  const pill = useId()
  const tabs = kind === 'tabs'
  const at = options.findIndex((o) => o.value === value)

  const fit = () => {
    const el = box.current
    if (!el || !compact) return
    delete el.dataset.compact
    if (el.scrollWidth > el.clientWidth) el.dataset.compact = ''
  }
  useLayoutEffect(fit)
  useEffect(() => {
    const around = box.current?.parentElement
    if (!around || !compact) return
    const watch = new ResizeObserver(fit)
    watch.observe(around)
    return () => watch.disconnect()
  }, [compact])

  const onKeyDown = (e: KeyboardEvent) => {
    const last = options.length - 1
    const next = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at <= 0 ? last : at - 1, Home: 0, End: last }[e.key]
    if (next === undefined) return
    e.preventDefault()
    onChange(options[next].value)
    box.current?.querySelectorAll('button')[next]?.focus()
  }

  return (
    <div ref={box} role={tabs ? 'tablist' : 'radiogroup'} aria-label={label} onKeyDown={onKeyDown} className={cn('group/segmented inline-flex max-w-full rounded-full bg-muted p-1', className)}>
      {options.map(({ value: v, label: words, icon: Icon }, i) => {
        const on = v === value
        return (
          <button
            key={v}
            type="button"
            {...(tabs ? { role: 'tab', 'aria-selected': on, 'aria-controls': panel, id: panel && tabId(panel, v) } : { role: 'radio', 'aria-checked': on })}
            tabIndex={i === Math.max(0, at) ? 0 : -1}
            onClick={() => onChange(v)}
            className={cn(
              'relative inline-flex h-8 items-center justify-center rounded-full px-3.5 text-[13px] font-medium whitespace-nowrap transition-colors duration-150 outline-none focus-visible:ring-[3px] focus-visible:ring-ring pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1.5',
              on ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
              compact ? 'flex-1 max-sm:px-2' : 'min-w-0 flex-auto max-[360px]:px-2',
            )}
          >
            {on ? (
              <motion.span layoutId={pill} layoutDependency={value} transition={{ duration: 0.2, ease: [0.32, 0.72, 0, 1] }} className="absolute inset-0 rounded-full bg-segment shadow-soft" />
            ) : null}
            <span className="relative flex min-w-0 items-center gap-1.5">
              {Icon ? <Icon className="size-3.5 shrink-0" /> : null}
              <span className={cn('truncate', compact && 'group-data-compact/segmented:sr-only')}>{words}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}
