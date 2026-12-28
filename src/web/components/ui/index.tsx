// The parts shared screens (src/screens) are made of, in a browser. The phone's are in mobile/src/ui: same names, same props.
import { useNavigate } from '@tanstack/react-router'
import { AnimatePresence, motion } from 'motion/react'
import { createContext, useContext, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { ImageOff } from 'lucide-react'
import { cn } from '@client/format'
import type { ButtonLook } from '@screens/look'
import { useViewer } from '../chat/viewer'
import { Button as WebButton, buttonVariants } from './button'
import { MoreHorizontal } from './icons'
import { List } from './list'
import { Menu as WebMenu } from './menu'
import { Tooltip } from './tooltip'

export { Markdown } from '../chat/markdown'
export { ChooseRow } from './choose-row'
export { Fading, Glide, Pop } from './motion'
export { BrainLogo } from '../status'
export { AgentAvatar as Avatar } from './avatar'
export { Choose, DatePick, Field, Input, Options, TextArea } from './fields'
export { Empty, LoadError, Skeleton } from './misc'
export { Confirm, Row, SaveBar, Section, Sheet } from './page'
export { pickAvatar } from './pick-avatar'
export { Dot, Pill } from './pill'
export { Segmented } from './segmented'
export { Sound } from './sound'
export { Spinner } from './spinner'
export { Switch, SwitchRow } from './switch'
export { Swipe } from './swipe'

interface Box {
  className?: string
  children?: ReactNode
  /** for screen readers */
  label?: string
}

const COLUMN = 'flex flex-col'
const RING = 'outline-none focus-visible:ring-[3px] focus-visible:ring-ring'

export function View({ className, children, label, role }: Box & { role?: 'list' | 'listitem' | 'group' | 'status' | 'alert' | 'img' }) {
  if (role === 'list')
    return (
      <List aria-label={label} className={cn(COLUMN, className)}>
        {children}
      </List>
    )
  return (
    <div role={role} aria-label={label} className={cn(COLUMN, className)}>
      {children}
    </div>
  )
}

/** Stays at its max height and scrolls. */
export function Scroll({ className, children }: Box) {
  return <div className={cn('overflow-auto scrollbar-thin', className)}>{children}</div>
}

const InText = createContext(false)

export function Text({ className, children, heading }: Box & { heading?: boolean }) {
  const Tag = useContext(InText) ? 'span' : heading ? 'h2' : 'p'
  return (
    <InText value>
      <Tag className={className}>{children}</Tag>
    </InText>
  )
}

/** Something to press that isn't a button to look at: a row, a line. With a label it has no words, so the label also shows on hover. */
export function Press({ className, children, label, onPress, disabled, expanded, checked }: Box & { onPress: () => void; disabled?: boolean; expanded?: boolean; checked?: boolean }) {
  const button = (
    <button
      type="button"
      role={checked === undefined ? undefined : 'checkbox'}
      onClick={onPress}
      disabled={disabled}
      aria-label={label}
      aria-expanded={expanded}
      aria-checked={checked}
      className={cn(COLUMN, 'text-left', RING, className)}
    >
      {children}
    </button>
  )
  return label ? <Tooltip label={label}>{button}</Tooltip> : button
}

/** Goes to a place in igor or on the web, or shows a file; one that can't be shown is saved under the name in `download`. */
export function Link({ className, children, label, href, download, isHere }: Box & { href: string; download?: string; isHere?: boolean }) {
  const navigate = useNavigate()
  const view = useViewer()
  const isWeb = /^https?:/.test(href)
  const go = (e: MouseEvent) => {
    if (isWeb || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    if (!download) void navigate({ href })
    else if (!view(href)) return
    e.preventDefault()
  }
  return (
    <a
      href={href}
      aria-label={label}
      aria-current={isHere ? 'page' : undefined}
      className={cn(COLUMN, RING, className)}
      download={download}
      onClick={go}
      {...(isWeb && { target: '_blank', rel: 'noopener noreferrer' })}
    >
      {children}
    </a>
  )
}

export type IconType = ComponentType<{ className?: string; strokeWidth?: number }>

export function Icon({ of: Of, className, strokeWidth = 1.75 }: { of: IconType; className?: string; strokeWidth?: number }) {
  return <Of className={className} strokeWidth={strokeWidth} />
}

/** Without a label it is only for the eye. */
export const Image = ({ src, label = '', className }: { src: string; label?: string; className?: string }) => <img src={src} alt={label} loading="lazy" className={className} />

/** A text file they pick; null when they don't. */
export const pickText = () =>
  new Promise<{ name: string; text: string } | null>((done) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.oncancel = () => done(null)
    input.onchange = () => {
      const file = input.files?.[0]
      if (file) void file.text().then((text) => done({ name: file.name, text }))
      else done(null)
    }
    input.click()
  })

interface ButtonProps extends ButtonLook {
  icon?: IconType
  children?: string
  /** what it does, when it's only an icon, or when its word needs more to make sense */
  label?: string
  onPress?: () => void
  /** a page on the web that it opens */
  href?: string
  /** it's what goes on from here: Enter presses it where nothing else wants that key */
  leads?: boolean
  /** one of several, and whether it's this one */
  pressed?: boolean
  loading?: boolean
  disabled?: boolean
}

export function Button({ icon, children, label, onPress, href, leads, pressed, loading, disabled, ...look }: ButtonProps) {
  const next = leads ? '' : undefined
  const inside = (
    <>
      {icon ? <Icon of={icon} strokeWidth={children ? 2.25 : 1.75} /> : null}
      {children ? <span className="min-w-0 truncate">{children}</span> : null}
    </>
  )
  return href ? (
    <a data-next={next} href={href} target="_blank" rel="noopener noreferrer" aria-label={label} onClick={onPress} className={buttonVariants({ ...look, className: 'max-w-full' })}>
      {inside}
    </a>
  ) : (
    <WebButton data-next={next} onClick={onPress} aria-label={label} aria-pressed={pressed} loading={loading} disabled={disabled} className="max-w-full" {...look}>
      {inside}
    </WebButton>
  )
}

/** How loud it is, 0 to 1, a bar for each moment. */
export const Bars = ({ levels }: { levels: number[] }) => (
  <span className="flex h-6 shrink-0 items-center gap-[3px]" aria-hidden="true">
    {levels.map((level, i) => (
      <span key={i} className="w-[3px] rounded-full bg-brand transition-[height] duration-75" style={{ height: 4 + level * 20 }} />
    ))}
  </span>
)

/** Something is on for as long as it's held down: with a finger, the mouse, or Space and Enter. */
export function HoldButton({ children, held, onHold, disabled }: { children: string; held: boolean; onHold: (on: boolean) => void; disabled?: boolean }) {
  const isKey = (e: KeyboardEvent) => e.key === ' ' || e.key === 'Enter'
  return (
    <button
      type="button"
      // it keeps the focus: a line that breaks is back in a moment
      aria-disabled={disabled}
      aria-pressed={held}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId)
        onHold(true)
      }}
      onPointerUp={() => onHold(false)}
      onPointerCancel={() => onHold(false)}
      onKeyDown={(e) => {
        if (!isKey(e)) return
        e.preventDefault()
        if (!e.repeat) onHold(true)
      }}
      onKeyUp={(e) => isKey(e) && onHold(false)}
      onBlur={() => onHold(false)}
      onContextMenu={(e) => e.preventDefault()}
      className={cn(
        'h-12 w-full touch-none rounded-2xl text-[14px] font-medium transition-colors select-none',
        RING,
        held ? 'bg-brand text-brand-foreground' : 'bg-secondary text-secondary-foreground hover:bg-accent',
        disabled && 'opacity-50',
      )}
    >
      {children}
    </button>
  )
}

export interface MenuItem {
  label: string
  icon?: IconType
  onPress: () => void
  destructive?: boolean
  disabled?: boolean
}

/** A button with more to do behind it. */
export const Menu = ({ label, icon = MoreHorizontal, items }: { label: string; icon?: IconType; items: (MenuItem | null | false)[] }) => (
  <WebMenu
    trigger={
      <WebButton variant="quiet" size="icon" aria-label={label}>
        <Icon of={icon} />
      </WebButton>
    }
    items={items.map((i) => i && { ...i, icon: i.icon ? <Icon of={i.icon} /> : undefined, onSelect: i.onPress })}
  />
)

/** How far along it is, from 0 to 1. */
export function Progress({ value, label }: { value: number; label: string }) {
  const pct = Math.round(value * 100)
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full bg-brand transition-[width] duration-500" style={{ width: `${pct}%` }} />
    </div>
  )
}

/** Text that says something is still going on, in its own colour. */
export function Working({ className, children }: Box) {
  return <Text className={cn('shimmer-text', className)}>{children}</Text>
}

/** Comes in softly. */
export function Appear({ className, children, label, role }: Parameters<typeof View>[0]) {
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} role={role} aria-label={label} className={cn(COLUMN, className)}>
      {children}
    </motion.div>
  )
}

/** Opens and closes at its own height. */
export function Expand({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.2, ease: [0.32, 0.72, 0, 1] }}
          className="overflow-hidden"
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

/** A picture in a chat: small, and the whole of it when pressed. One that's gone is its name. `inRow`: next to others, all as high. */
export function Picture({ src, name, inRow }: { src: string; name: string; inRow?: boolean }) {
  const [state, setState] = useState<'loading' | 'here' | 'gone'>('loading')
  const view = useViewer()
  const height = inRow ? 'h-40' : 'h-60'
  if (state === 'gone')
    return (
      <div className={cn('flex max-w-full items-center gap-2 rounded-xl bg-muted px-4 text-[13px] text-muted-foreground', inRow ? height : 'h-14')}>
        <ImageOff className="size-4 shrink-0" strokeWidth={1.75} />
        <span className="max-w-48 truncate">{name}</span>
      </div>
    )
  return (
    <button
      type="button"
      onClick={() => view(src)}
      aria-label={`Open ${name}`}
      className={cn('max-w-full overflow-hidden rounded-xl bg-muted ring-1 ring-border transition-opacity hover:opacity-90', height, state === 'loading' && 'aspect-[4/3] animate-pulse')}
    >
      <img
        src={src}
        alt={name}
        onLoad={() => setState('here')}
        onError={() => setState('gone')}
        className={cn('h-full max-w-full object-cover transition-opacity duration-200', inRow && 'max-w-72', state === 'loading' && 'opacity-0')}
      />
    </button>
  )
}

/** What's longer is cut there, until the rest is asked for. */
export function Fold({ height, children }: { height: number; children: ReactNode }) {
  const inside = useRef<HTMLDivElement>(null)
  const [isLong, setIsLong] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    // a line more isn't worth a button
    const measure = () => setIsLong(inside.current!.offsetHeight > height + 30)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(inside.current!)
    return () => ro.disconnect()
  }, [height])
  const cut = isLong && !open
  return (
    <>
      <div style={cut ? { maxHeight: height } : undefined} className={cn(cut && 'overflow-hidden mask-b-from-[calc(100%-3rem)]')}>
        <div ref={inside}>{children}</div>
      </div>
      {isLong ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={cn('mt-1.5 block self-start text-[13px] font-medium text-muted-foreground hover:text-foreground', RING)}
        >
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </>
  )
}

/** Somebody is about to say something: as high as a line of what they write. */
export const Typing = () => (
  <div className="prose-igor flex h-[1lh] items-center gap-1" aria-hidden="true">
    {[0, 160, 320].map((ms) => (
      <span key={ms} className="m-0! size-1.5 animate-typing rounded-full bg-muted-foreground" style={{ animationDelay: `${ms}ms` }} />
    ))}
  </div>
)
let playing: HTMLAudioElement | null = null
/** Plays a short sound of igor's, once; the one before stops. Whole first: Safari plays nothing that it can't ask for in parts. */
export async function play(url: string) {
  playing?.pause()
  const mine = (playing = new Audio())
  const res = await fetch(url)
  if (!res.ok) throw new Error('Couldn’t play it.')
  if (playing !== mine) return
  mine.src = URL.createObjectURL(await res.blob())
  mine.onended = () => URL.revokeObjectURL(mine.src)
  await mine.play()
}

/** A phone answers a press with a small knock. */
export const haptic = () => {}
export const copy = (text: string) => navigator.clipboard.writeText(text)
/** What was copied last, '' when the person says no. null: this browser doesn't give it. */
export const paste = navigator.clipboard?.readText
  ? () =>
      navigator.clipboard
        .readText()
        .then((t) => t.trim())
        .catch(() => '')
  : null

export const openWeb = (url: string) => void window.open(url, '_blank', 'noopener')
