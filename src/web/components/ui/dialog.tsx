import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { X } from 'lucide-react'
import { useRef, type ReactNode } from 'react'
import { useUnsaved } from '@web/lib/unsaved'
import { cn } from '@web/lib/utils'
import { Button } from './button'

const backdrop =
  'fixed inset-0 z-40 min-h-dvh bg-black/25 backdrop-blur-[2px] transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0 dark:bg-black/55 supports-[-webkit-touch-callout:none]:absolute'

interface DialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  className?: string
  /** hide the visible title (still announced) */
  hideTitle?: boolean
  /** there is something in it that would be lost: only its buttons close it, not a click beside it or Escape */
  filled?: boolean
}

/** Centered modal; becomes a bottom sheet on phones. */
export function Dialog({ open, onOpenChange, title, description, children, footer, className, hideTitle, filled = false }: DialogProps) {
  const body = useRef<HTMLDivElement>(null)
  useUnsaved(open && filled)
  return (
    <BaseDialog.Root
      open={open}
      onOpenChange={(o, { reason }) => {
        if (!filled || (reason !== 'outside-press' && reason !== 'escape-key')) onOpenChange(o)
      }}
    >
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className={backdrop} />
        <BaseDialog.Popup
          // the first field, not the close button above it. On a touch screen that would bring up the keyboard.
          initialFocus={(how) => (how !== 'touch' && body.current?.querySelector<HTMLElement>('input:not([hidden], [type=hidden], [type=file]), textarea, select')) || true}
          className={cn(
            'fixed z-50 flex max-h-[min(88dvh,800px)] flex-col overflow-hidden bg-popover text-popover-foreground shadow-pop outline-none',
            'inset-x-0 bottom-0 rounded-t-2xl pb-safe transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] data-ending-style:translate-y-full data-starting-style:translate-y-full',
            'sm:inset-auto sm:top-1/2 sm:left-1/2 sm:w-[min(520px,calc(100vw-2rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border sm:pb-0 sm:transition-[opacity,scale] sm:duration-150 sm:data-ending-style:translate-y-[-50%] sm:data-ending-style:scale-[0.97] sm:data-ending-style:opacity-0 sm:data-starting-style:translate-y-[-50%] sm:data-starting-style:scale-[0.97] sm:data-starting-style:opacity-0',
            className,
          )}
        >
          <div className={cn('flex items-start gap-3 px-5 pt-5 pb-1', hideTitle && 'absolute inset-x-0 top-0 z-10')}>
            <div className={cn('min-w-0 flex-1', hideTitle && 'sr-only')}>
              <BaseDialog.Title className="text-[17px] font-semibold tracking-tight">{title}</BaseDialog.Title>
              {description ? <BaseDialog.Description className="mt-1 text-[14px] text-muted-foreground">{description}</BaseDialog.Description> : null}
            </div>
            <BaseDialog.Close render={<Button variant="quiet" size="icon-sm" aria-label="Close" tooltip={false} className={cn('-mt-1 -mr-2', hideTitle && 'ml-auto')} />}>
              <X />
            </BaseDialog.Close>
          </div>
          <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-5 py-3 scrollbar-thin">
            {children}
          </div>
          {footer ? <div className="flex justify-end gap-2 border-t px-5 py-3.5">{footer}</div> : null}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}

interface SheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  side?: 'left' | 'right'
  title: string
  children: ReactNode
  className?: string
  showTitle?: boolean
}

/** A panel that slides in from the side. */
export function Sheet({ open, onOpenChange, side = 'left', title, children, className, showTitle }: SheetProps) {
  return (
    <BaseDialog.Root open={open} onOpenChange={(o) => onOpenChange(o)}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className={backdrop} />
        <BaseDialog.Popup
          className={cn(
            'fixed inset-y-0 z-50 flex w-[min(340px,88vw)] flex-col bg-sidebar text-foreground shadow-pop outline-none transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]',
            side === 'left'
              ? 'left-0 border-r data-ending-style:-translate-x-full data-starting-style:-translate-x-full'
              : 'right-0 w-[min(420px,92vw)] desktop:max-sm:w-full border-l bg-background data-ending-style:translate-x-full data-starting-style:translate-x-full',
            className,
          )}
        >
          {showTitle ? (
            <div className="top-bar flex h-14 shrink-0 items-center gap-2 border-b px-4 pt-safe">
              <BaseDialog.Title className="flex-1 text-[15px] font-semibold">{title}</BaseDialog.Title>
              <BaseDialog.Close render={<Button variant="quiet" size="icon-sm" aria-label="Close" tooltip={false} />}>
                <X />
              </BaseDialog.Close>
            </div>
          ) : (
            <BaseDialog.Title className="sr-only">{title}</BaseDialog.Title>
          )}
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}

interface ConfirmProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description: ReactNode
  confirmLabel: string
  onConfirm: () => void
  destructive?: boolean
  loading?: boolean
}

export function Confirm({ open, onOpenChange, title, description, confirmLabel, onConfirm, destructive, loading }: ConfirmProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant={destructive ? 'destructive' : 'primary'} onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </>
      }
    />
  )
}
