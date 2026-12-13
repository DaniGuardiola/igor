// The parts shared screens (src/screens) are made of, in a browser. The phone's are in mobile/src/ui: same names, same props.
import { useNavigate } from '@tanstack/react-router'
import { AnimatePresence, motion } from 'motion/react'
import { createContext, useContext, useState, type ChangeEvent, type ComponentType, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { cn } from '@client/format'
import type { ButtonLook } from '@screens/look'
import { Button as WebButton } from './button'
import { Dialog } from './dialog'
import { SecretInput, Input as WebInput } from './input'
import { Tooltip } from './tooltip'

export { AgentAvatar as Avatar } from './avatar'
export { pickAvatar } from './pick-avatar'
export { Markdown } from '../chat/markdown'
export { Empty, LoadError } from './misc'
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

export function Text({ className, children }: Box) {
  const Tag = useContext(InText) ? 'span' : 'p'
  return (
    <InText value>
      <Tag className={className}>{children}</Tag>
    </InText>
  )
}

/** Something to press that isn't a button to look at: a row, a line. With a label it has no words, so the label also shows on hover. */
export function Press({ className, children, label, onPress, disabled, expanded }: Box & { onPress: () => void; disabled?: boolean; expanded?: boolean }) {
  const button = (
    <button type="button" onClick={onPress} disabled={disabled} aria-label={label} aria-expanded={expanded} className={cn(COLUMN, 'text-left', RING, className)}>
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

interface InputProps {
  value: string
  onChange: (value: string) => void
  /** what it is, for screen readers */
  label: string
  placeholder?: string
  /** what is typed: the keyboard, capitals and corrections follow from it */
  kind?: 'text' | 'email' | 'url' | 'number' | 'code'
  /** a password or a key: hidden, unless the eye says otherwise */
  secret?: boolean
  autoFocus?: boolean
  disabled?: boolean
  onSubmit?: () => void
  className?: string
}

const KEYBOARD = { text: undefined, email: 'email', url: 'url', number: 'numeric', code: undefined } as const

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
    autoComplete: 'off',
    ...(words ? {} : { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false }),
    className: cn(kind === 'code' && 'font-mono', className),
  }
  return secret ? <SecretInput {...all} label={label.toLowerCase()} /> : <WebInput {...all} />
}

interface ButtonProps extends ButtonLook {
  icon?: IconType
  children: string
  onPress: () => void
  loading?: boolean
  disabled?: boolean
}

export function Button({ icon, children, onPress, ...look }: ButtonProps) {
  return (
    <WebButton onClick={onPress} {...look}>
      {icon ? <Icon of={icon} strokeWidth={2.25} /> : null}
      {children}
    </WebButton>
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
