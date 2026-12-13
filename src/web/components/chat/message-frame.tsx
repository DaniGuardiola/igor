// What can be done with a message: its buttons at the foot for a mouse and the keyboard, a sheet after a long press for a finger.
import { Check, Copy, Download, Reply as ReplyIcon, type LucideIcon } from 'lucide-react'
import { createContext, useContext, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { api } from '@client/api'
import { cn, formatMoment } from '@client/format'
import { wordsOf, type Reply } from '@client/quote'
import type { MessageFrame } from '@screens/chat/messages'
import { Button, buttonVariants } from '../ui/button'
import { Dialog } from '../ui/dialog'
import { Tooltip } from '../ui/tooltip'

/** Answers a message. */
export const ReplyTo = createContext<{ reply: (to: Reply) => void; agentName: string }>({ reply: () => {}, agentName: '' })

const LONG = 450

/** A finger that stays. One that moves scrolls, and a link has the browser's own menu. */
function useLongPress(onLong: () => void) {
  const held = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null)
  /** the finger is still down after it: letting go isn't a press on what's under it */
  const done = useRef(false)
  const end = () => {
    if (held.current) clearTimeout(held.current.timer)
    held.current = null
  }
  return {
    onPointerDown: (e: PointerEvent) => {
      end()
      done.current = false
      if (e.pointerType !== 'touch' || !e.isPrimary || (e.target as Element).closest('a:not([download]), audio')) return
      const timer = setTimeout(() => {
        done.current = true
        onLong()
      }, LONG)
      held.current = { x: e.clientX, y: e.clientY, timer }
    },
    onPointerMove: (e: PointerEvent) => {
      const from = held.current
      if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 10) end()
    },
    onPointerUp: end,
    onPointerCancel: end,
    onClickCapture: (e: React.MouseEvent) => {
      if (!done.current) return
      done.current = false
      e.preventDefault()
      e.stopPropagation()
    },
    onContextMenu: (e: React.MouseEvent) => {
      if (held.current || done.current) e.preventDefault()
    },
  }
}

export const WebFrame: MessageFrame = ({ parts, mine, from, at, foot, children }) => {
  const { reply, agentName } = useContext(ReplyTo)
  /** null: it never was, and most of a long chat's never are */
  const [open, setOpen] = useState<boolean | null>(null)
  const [copied, setCopied] = useState(false)
  const press = useLongPress(() => setOpen(true))
  const words = wordsOf(parts)
  const files = parts.filter((p) => p.type === 'file')
  // steps alone: there is nothing in it to answer
  if (!words)
    return (
      <div>
        {children}
        {foot}
      </div>
    )
  const hasText = parts.some((p) => p.type === 'text' && !p.private && p.text.trim())

  const copy = () =>
    navigator.clipboard.writeText(words).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1600)
      },
      () => toast.error('Couldn’t copy that.'),
    )
  const actions: Action[] = [
    { label: 'Reply', icon: ReplyIcon, run: () => reply({ who: mine ? 'You' : (from ?? agentName), text: words }) },
    ...(hasText ? [{ label: 'Copy', icon: copied ? Check : Copy, run: () => void copy() }] : []),
    ...(files.length === 1 ? [{ label: 'Save', icon: Download, href: api.fileUrl(files[0].fileId), name: files[0].name }] : []),
  ]

  // the sheet stands beside it: a finger held there is no long press on the message
  return (
    <>
      <div data-message="" className="group/message relative min-w-0 pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none] [&_a]:[-webkit-touch-callout:default]" {...press}>
        {children}
        <div className={cn('flex items-center gap-1.5', mine && 'flex-row-reverse')}>
          {foot}
          <div
            role="toolbar"
            aria-label="This message"
            onKeyDown={onArrow}
            className={cn(
              'flex opacity-0 transition-opacity duration-100 group-hover/message:opacity-100 focus-within:opacity-100 pointer-coarse:not-focus-within:sr-only',
              foot ? 'mt-1 h-5 items-center' : cn('absolute -bottom-6 z-10 rounded-lg bg-background', mine ? 'right-1' : '-left-1.5'),
            )}
          >
            {actions.map((a, i) => (
              <Act key={a.label} {...a} small tabIndex={i ? -1 : 0} />
            ))}
          </div>
        </div>
      </div>
      {open === null ? null : (
        <Dialog open={open} onOpenChange={setOpen} title={<span className="text-[14px] font-medium tracking-normal text-muted-foreground">{formatMoment(at)}</span>}>
          <p className="max-h-[40dvh] overflow-y-auto overscroll-contain pb-3 text-[15px] leading-relaxed break-words whitespace-pre-wrap select-text">{words}</p>
          <div className="-mx-2 flex flex-col">
            {actions.map(({ run, ...a }) => (
              <Act
                key={a.label}
                {...a}
                run={() => {
                  setOpen(false)
                  run?.()
                }}
              />
            ))}
          </div>
        </Dialog>
      )}
    </>
  )
}

/** One stop for Tab, and the arrows from there. */
const onArrow = (e: KeyboardEvent<HTMLElement>) => {
  const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('a, button')]
  if (by) all[(all.indexOf(document.activeElement as HTMLElement) + by + all.length) % all.length]?.focus()
}

interface Action {
  label: string
  icon: LucideIcon
  run?: () => void
  /** a file to save, and its name */
  href?: string
  name?: string
}

function Act({ label, icon: Icon, run, href, name, small, tabIndex }: Action & { small?: boolean; tabIndex?: number }) {
  const look = small ? buttonVariants({ variant: 'quiet', size: 'icon-xs' }) : 'flex h-12 w-full items-center gap-3 rounded-xl px-2 text-left text-[16px] active:bg-accent'
  const inside: ReactNode = (
    <>
      <Icon className={small ? undefined : 'size-5 text-muted-foreground'} strokeWidth={small ? 2 : 1.75} />
      {small ? null : label}
    </>
  )
  if (href) {
    const link = (
      <a href={href} download={name} aria-label={small ? label : undefined} onClick={run} tabIndex={tabIndex} className={look}>
        {inside}
      </a>
    )
    return small ? <Tooltip label={label}>{link}</Tooltip> : link
  }
  return small ? (
    <Button variant="quiet" size="icon-xs" aria-label={label} onClick={run} tabIndex={tabIndex}>
      {inside}
    </Button>
  ) : (
    <button type="button" onClick={run} className={look}>
      {inside}
    </button>
  )
}
