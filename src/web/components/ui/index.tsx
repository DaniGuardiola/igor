// The parts shared screens (src/screens) are made of, in a browser. The phone's are in mobile/src/ui: same names, same props.
import { useNavigate } from '@tanstack/react-router'
import { AnimatePresence, motion } from 'motion/react'
import { createContext, useContext, useState, type ChangeEvent, type ComponentType, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { cn } from '@client/format'
import type { ButtonLook } from '@screens/look'
import { Button as WebButton, buttonVariants } from './button'
import { Dialog, Confirm as WebConfirm } from './dialog'
import { MoreHorizontal } from './icons'
import { Hint, SecretInput, Input as WebInput } from './input'
import { Menu as WebMenu } from './menu'
import { Tooltip } from './tooltip'

export { Markdown } from '../chat/markdown'
export { AgentAvatar as Avatar } from './avatar'
export { ChooseRow } from './choose-row'
export { Empty, LoadError, Section, Skeleton } from './misc'
export { Fading, Glide, Pop } from './motion'
export { Pill } from './pill'
export { Segmented } from './segmented'
export { Spinner } from './spinner'
export { Switch, SwitchRow } from './switch'

interface Box {
  className?: string
  children?: ReactNode
  /** for screen readers */
  label?: string
}

const COLUMN = 'flex flex-col'
const RING = 'outline-none focus-visible:ring-[3px] focus-visible:ring-ring'

export function View({ className, children, label, role }: Box & { role?: 'list' | 'listitem' | 'group' | 'status' | 'alert' }) {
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

/** Goes to a place in igor or on the web, or saves a file under the name in `download`. */
export function Link({ className, children, label, href, download }: Box & { href: string; download?: string }) {
  const navigate = useNavigate()
  const go = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    void navigate({ href })
  }
  return (
    <a href={href} aria-label={label} className={cn(COLUMN, RING, className)} {...(download || /^https?:/.test(href) ? { download, target: '_blank', rel: 'noopener noreferrer' } : { onClick: go })}>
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

interface InputProps {
  value: string
  onChange: (value: string) => void
  /** what it is, for screen readers */
  label: string
  placeholder?: string
  /** what is typed: the keyboard, capitals and corrections follow from it; name: an account, an ID */
  kind?: 'text' | 'email' | 'url' | 'number' | 'code' | 'name'
  /** a password or a key: hidden, unless the eye says otherwise */
  secret?: boolean
  autoFocus?: boolean
  disabled?: boolean
  onSubmit?: () => void
  className?: string
}

const KEYBOARD = { text: undefined, email: 'email', url: 'url', number: 'numeric', code: undefined, name: undefined } as const

export function Input({ onChange, label, kind = 'text', secret, onSubmit, className, ...props }: InputProps) {
  const words = kind === 'text' && !secret
  const all = {
    ...props,
    'aria-label': label,
    onChange: (e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value),
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.nativeEvent.isComposing || !onSubmit) return
      e.preventDefault()
      onSubmit()
    },
    inputMode: KEYBOARD[kind],
    autoComplete: kind === 'code' ? 'one-time-code' : 'off',
    ...(words ? {} : { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false }),
    className: cn(kind === 'code' && 'font-mono', className),
  }
  return secret ? <SecretInput {...all} label={label.toLowerCase()} /> : <WebInput {...all} />
}

/** A field with its name above it. */
export const Field = ({ label, help, children }: { label: string; help?: string; children: ReactNode }) => (
  <label className="block">
    <span className="mb-1.5 block text-[13px] font-medium">{label}</span>
    {children}
    {help ? <Hint>{help}</Hint> : null}
  </label>
)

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
  loading?: boolean
  disabled?: boolean
}

export function Button({ icon, children, label, onPress, href, loading, disabled, ...look }: ButtonProps) {
  const inside = (
    <>
      {icon ? <Icon of={icon} strokeWidth={children ? 2.25 : 1.75} /> : null}
      {children}
    </>
  )
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label} onClick={onPress} className={buttonVariants(look)}>
      {inside}
    </a>
  ) : (
    <WebButton onClick={onPress} aria-label={label} loading={loading} disabled={disabled} {...look}>
      {inside}
    </WebButton>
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

interface ConfirmProps {
  open: boolean
  onClose: () => void
  title: string
  text?: string
  /** what the button says */
  action: string
  onConfirm: () => void
  destructive?: boolean
  loading?: boolean
}

export const Confirm = ({ onClose, text, action, ...rest }: ConfirmProps) => <WebConfirm onOpenChange={(o) => !o && onClose()} description={text} confirmLabel={action} {...rest} />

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
