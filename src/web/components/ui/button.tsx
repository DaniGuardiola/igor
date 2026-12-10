import { cva, type VariantProps } from 'class-variance-authority'
import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@web/lib/utils'
import { Spinner } from './spinner'
import { Tooltip } from './tooltip'

export const buttonVariants = cva(
  'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full font-medium select-none transition-[background-color,color,box-shadow,opacity,transform] duration-150 outline-none focus-visible:ring-[3px] focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45 active:scale-[0.98] [&_svg]:pointer-events-none [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-foreground shadow-soft hover:bg-primary/88',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-accent',
        outline: 'border border-border-strong bg-card text-foreground shadow-soft hover:bg-accent',
        ghost: 'text-foreground hover:bg-accent',
        quiet: 'text-muted-foreground hover:bg-accent hover:text-foreground',
        destructive: 'bg-destructive text-white shadow-soft hover:bg-destructive/90',
        'destructive-ghost': 'text-destructive hover:bg-destructive-soft',
        brand: 'bg-brand text-white shadow-soft hover:bg-brand/90',
      },
      size: {
        xs: 'h-7 px-2.5 text-[12.5px] [&_svg]:size-3.5',
        sm: 'h-8 px-3 text-[13px] [&_svg]:size-4',
        md: 'h-9 px-4 text-sm [&_svg]:size-4',
        lg: 'h-11 px-5 text-[15px] [&_svg]:size-[18px]',
        icon: 'size-9 [&_svg]:size-[18px]',
        'icon-sm': 'size-8 [&_svg]:size-4',
        'icon-xs': 'size-7 [&_svg]:size-3.5',
      },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
)

export interface ButtonProps extends ComponentProps<'button'>, VariantProps<typeof buttonVariants> {
  loading?: boolean
  /** shown on hover. An icon-only button shows its aria-label by itself; false: nothing */
  tooltip?: ReactNode | false
}

export function Button({ className, variant, size, loading, disabled, children, type = 'button', tooltip, ...props }: ButtonProps) {
  const button = (
    <button type={type} className={cn(buttonVariants({ variant, size }), className)} disabled={disabled || loading} aria-busy={loading || undefined} {...props}>
      {loading ? <Spinner className="size-4" /> : null}
      {children}
    </button>
  )
  const hint = tooltip === false ? null : (tooltip ?? (size?.startsWith('icon') ? props['aria-label'] : null))
  return hint ? <Tooltip label={hint}>{button}</Tooltip> : button
}
