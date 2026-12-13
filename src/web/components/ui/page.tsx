// What a page is made of in a screen: its parts, their rows, and what comes over it. The phone's are in mobile/src/ui/page.tsx.
import { useRouterState } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useEffectEvent, useRef, type ReactNode } from 'react'
import { cn } from '@client/format'
import { useUnsaved } from '@web/lib/unsaved'
import { Button } from './button'
import { Dialog, Confirm as WebConfirm } from './dialog'
import { Link } from './index'

export const Section = ({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) => (
  <section className="py-4">
    {title || action ? (
      <div className="mb-3 flex items-center gap-3">
        <h2 className="min-w-0 flex-1 text-[15px] font-semibold tracking-tight">{title}</h2>
        {action}
      </div>
    ) : null}
    {children}
  </section>
)

interface RowProps {
  title: string
  /** a quieter line under the title */
  detail?: string
  icon?: ReactNode
  /** where it goes, in igor */
  href?: string
  onPress?: () => void
  /** at the end of it: a value, a button */
  children?: ReactNode
}

// -mt-px: in a box with a border, the first row's line is under the box's own
export const ROW = '-mt-px flex min-h-13 w-full flex-row items-center gap-3 border-t px-4 py-2.5 text-left'
const PRESSED = 'transition-colors outline-none hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-inset aria-[current=page]:bg-accent'

/** `hasValue`: there's something at the end of the row, and that gets shorter before the title does */
export const RowText = ({ title, detail, hasValue }: Pick<RowProps, 'title' | 'detail'> & { hasValue?: boolean }) => (
  <span className={hasValue && !detail ? 'shrink-0 grow' : 'min-w-0 flex-1'}>
    <span className="block text-[14px] font-medium break-words">{title}</span>
    {detail ? <span className="block text-[12.5px] break-words text-muted-foreground">{detail}</span> : null}
  </span>
)

/** One thing in a list. With `href` or `onPress` the whole row is the button. */
export function Row({ title, detail, icon, href, onPress, children }: RowProps) {
  const isHere = useRouterState({ select: (s) => !!href && s.location.pathname === href })
  const inside = (
    <>
      {icon}
      <RowText title={title} detail={detail} hasValue={!!children} />
      {typeof children === 'string' ? <span className="min-w-0 truncate text-[13.5px] text-muted-foreground">{children}</span> : children}
      {href || onPress ? <ChevronRight className="size-4 shrink-0 text-subtle-foreground in-[[data-side]]:hidden" /> : null}
    </>
  )
  if (href)
    return (
      <Link href={href} isHere={isHere} className={cn(ROW, PRESSED)}>
        {inside}
      </Link>
    )
  return onPress ? (
    <button type="button" onClick={onPress} className={cn(ROW, PRESSED)}>
      {inside}
    </button>
  ) : (
    <div className={ROW}>{inside}</div>
  )
}

interface SaveBarProps {
  /** something was typed */
  show: boolean
  saving?: boolean
  /** it can't be saved like this */
  disabled?: boolean
  onSave: () => void
  onDiscard: () => void
  /** somebody else wrote in it meanwhile: keeps what both wrote, and saving is only what's here */
  onBoth?: () => void
}

/** The one way to save what was typed on a page. It's last on it. */
export function SaveBar({ show, saving, disabled, onSave, onDiscard, onBoth }: SaveBarProps) {
  useUnsaved(show)
  /** the field they were in: its buttons go, and the focus with them */
  const from = useRef<HTMLElement | null>(null)
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 's') return
    e.preventDefault()
    if (show && !saving && !disabled) (onBoth ?? onSave)()
  })
  useEffect(() => {
    const listen = (e: KeyboardEvent) => onKey(e)
    addEventListener('keydown', listen)
    return () => removeEventListener('keydown', listen)
  }, [])
  return (
    <AnimatePresence onExitComplete={() => setTimeout(() => document.activeElement === document.body && !matchMedia('(pointer: coarse)').matches && from.current?.focus())}>
      {show ? (
        <motion.div
          initial={{ y: 16, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 16, opacity: 0 }}
          transition={{ duration: 0.18, ease: [0.32, 0.72, 0, 1] }}
          className="pointer-events-none sticky bottom-[max(16px,env(safe-area-inset-bottom))] z-10 mt-4 flex justify-center"
        >
          <div
            role="group"
            aria-label="Unsaved changes"
            onFocus={(e) => {
              if (e.relatedTarget instanceof HTMLElement && !e.currentTarget.contains(e.relatedTarget)) from.current = e.relatedTarget
            }}
            className="pointer-events-auto flex items-center gap-1.5 rounded-full border bg-popover p-1.5 shadow-pop"
          >
            <Button variant="ghost" size="sm" onClick={onDiscard} disabled={saving}>
              Discard
            </Button>
            {onBoth ? (
              <Button variant="outline" size="sm" onClick={onSave} disabled={saving || disabled}>
                Use mine
              </Button>
            ) : null}
            <Button size="sm" onClick={onBoth ?? onSave} loading={saving} disabled={disabled}>
              {onBoth ? 'Keep both' : 'Save'}
            </Button>
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

export const Sheet = ({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children?: ReactNode; footer?: ReactNode }) => (
  <Dialog open={open} onOpenChange={(o) => !o && onClose()} title={title} footer={footer}>
    {children}
  </Dialog>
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
