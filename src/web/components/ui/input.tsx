import { Tooltip } from './tooltip'
import { Eye, EyeOff } from 'lucide-react'
import { useState, type ComponentProps } from 'react'
import { cn } from '@client/format'

export const fieldClass =
  'w-full rounded-xl border border-input bg-card px-3.5 text-[16px] text-foreground shadow-[inset_0_1px_1px_rgb(0_0_0/0.02)] outline-none transition-[border-color,box-shadow] placeholder:text-subtle-foreground focus:border-brand/60 focus:ring-[3px] focus:ring-ring/40 disabled:opacity-60 sm:text-[15px]'

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cn(fieldClass, 'h-11', className)} {...props} />
}

/** A password, a key: hidden, unless the eye says otherwise. */
export function SecretInput({ className, label = 'it', ...props }: Omit<ComponentProps<'input'>, 'type'> & { label?: string }) {
  const [shown, setShown] = useState(false)
  return (
    <div className="relative">
      <input type={shown ? 'text' : 'password'} className={cn(fieldClass, 'h-11 pr-11', className)} {...props} />
      <Tooltip label={shown ? `Hide ${label}` : `Show ${label}`}>
        <button
          type="button"
          onClick={() => setShown((x) => !x)}
          aria-label={shown ? `Hide ${label}` : `Show ${label}`}
          aria-pressed={shown}
          className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-xl text-subtle-foreground outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </Tooltip>
    </div>
  )
}

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return <textarea className={cn(fieldClass, 'min-h-24 resize-none py-3 leading-relaxed', className)} {...props} />
}

const CHEVRON = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E")`

/** Native select (best on phones) styled like the other fields. */
export function Select({ className, style, ...props }: ComponentProps<'select'>) {
  return (
    <select className={cn(fieldClass, 'h-11 appearance-none bg-position-[right_12px_center] bg-size-[16px] bg-no-repeat pr-9', className)} style={{ backgroundImage: CHEVRON, ...style }} {...props} />
  )
}

export function Label({ className, ...props }: ComponentProps<'label'>) {
  return <label className={cn('mb-1.5 block text-[13px] font-medium text-foreground', className)} {...props} />
}

export function Hint({ className, ...props }: ComponentProps<'p'>) {
  return <p className={cn('mt-1.5 text-[13px] text-muted-foreground', className)} {...props} />
}
