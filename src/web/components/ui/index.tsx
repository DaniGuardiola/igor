// The parts shared screens (src/screens) are made of, in a browser. The phone's are in mobile/src/ui: same names, same props.
import { useNavigate } from '@tanstack/react-router'
import { AnimatePresence, motion } from 'motion/react'
import { createContext, useContext, useRef, useState, type ComponentType, type MouseEvent, type ReactNode } from 'react'
import { cn } from '@client/format'
import type { ButtonLook } from '@screens/look'
import { Button as WebButton } from './button'
import { Dialog } from './dialog'
import { CalendarDays } from './icons'
import { Input as WebInput } from './input'
import { Tooltip } from './tooltip'

export { Markdown } from '../chat/markdown'
export { Empty, LoadError, Skeleton } from './misc'
export { Segmented } from './segmented'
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

export function View({ className, children, label, role }: Box & { role?: 'list' | 'listitem' | 'group' | 'status' }) {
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
  const Tag = useContext(InText) ? 'span' : heading ? 'h3' : 'p'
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

/** Goes to a place in igor, or saves a file under the name in `download`. */
export function Link({ className, children, label, href, download }: Box & { href: string; download?: string }) {
  const navigate = useNavigate()
  const go = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    void navigate({ href })
  }
  return (
    <a href={href} aria-label={label} className={cn(COLUMN, RING, className)} {...(download ? { download, target: '_blank', rel: 'noopener' } : { onClick: go })}>
      {children}
    </a>
  )
}

export type IconType = ComponentType<{ className?: string; strokeWidth?: number }>

export function Icon({ of: Of, className, strokeWidth = 1.75 }: { of: IconType; className?: string; strokeWidth?: number }) {
  return <Of className={className} strokeWidth={strokeWidth} />
}

/** Without a label it is only for the eye. */
export const Image = ({ src, label = '', className }: { src: string; label?: string; className?: string }) => <img src={src} alt={label} className={className} />

interface ButtonProps extends ButtonLook {
  icon?: IconType
  children?: string
  /** what it does, when it's only an icon */
  label?: string
  onPress: () => void
  loading?: boolean
  disabled?: boolean
}

export function Button({ icon, children, label, onPress, ...look }: ButtonProps) {
  return (
    <WebButton onClick={onPress} aria-label={label} {...look}>
      {icon ? <Icon of={icon} strokeWidth={children ? 2.25 : 1.75} /> : null}
      {children}
    </WebButton>
  )
}

interface InputProps {
  value: string
  onChange: (value: string) => void
  /** what it is, for screen readers */
  label: string
  placeholder?: string
  autoFocus?: boolean
  disabled?: boolean
  onSubmit?: () => void
  className?: string
}

export const Input = ({ label, onChange, onSubmit, ...rest }: InputProps) => (
  <WebInput
    aria-label={label}
    onChange={(e) => onChange(e.target.value)}
    onKeyDown={(e) => {
      if (e.key === 'Enter' && !e.nativeEvent.isComposing) onSubmit?.()
    }}
    enterKeyHint={onSubmit && 'done'}
    {...rest}
  />
)

/** A day, as `2026-12-13`; '' is none. */
export function DatePick({ value, onChange, label }: { value: string; onChange: (day: string) => void; label: string }) {
  const field = useRef<HTMLInputElement>(null)
  return (
    <span className="relative inline-flex">
      <input ref={field} type="date" tabIndex={-1} aria-hidden="true" value={value} onChange={(e) => onChange(e.target.value)} className="pointer-events-none absolute inset-0 opacity-0" />
      <WebButton size={value ? 'sm' : 'icon-sm'} variant={value ? 'primary' : 'outline'} aria-label={value ? `${label}, ${value}` : label} onClick={() => field.current?.showPicker()}>
        <CalendarDays />
        {value ? dayLabel(value) : null}
      </WebButton>
    </span>
  )
}
const dayLabel = (day: string) => new Date(`${day}T00:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })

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

/** A picture in a chat: small, and the whole of it when pressed. */
export function Picture({ src, name }: { src: string; name: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="block overflow-hidden rounded-xl border bg-muted transition-opacity hover:opacity-90" aria-label={`Open ${name}`}>
        <img src={src} alt={name} loading="lazy" className="max-h-72 max-w-full object-cover sm:max-w-sm" />
      </button>
      <Dialog open={open} onOpenChange={setOpen} title={name} className="sm:w-[min(960px,calc(100vw-2rem))]">
        <img src={src} alt={name} className="mx-auto max-h-[75dvh] rounded-lg object-contain" />
      </Dialog>
    </>
  )
}

export function Sound({ src }: { src: string }) {
  return <audio controls src={src} className="h-10 w-full max-w-sm" preload="none" />
}

/** A phone answers a press with a small knock. */
export const haptic = () => {}
