import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@client/format'
import { buttonBox, buttonText, type ButtonLook } from '@screens/look'
import { Spinner } from './spinner'
import { Tooltip } from './tooltip'

const ICON: Record<NonNullable<ButtonLook['size']>, string> = {
  xs: '[&_svg]:size-3.5',
  sm: '[&_svg]:size-4',
  md: '[&_svg]:size-4',
  lg: '[&_svg]:size-[18px]',
  icon: '[&_svg]:size-[18px]',
  'icon-sm': '[&_svg]:size-4',
  'icon-xs': '[&_svg]:size-3.5',
}

/** An icon alone takes a finger's width, however small it looks. */
const TOUCH = 'relative pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:size-11 pointer-coarse:after:-translate-1/2'

/** A button's whole look: here text and icons take it from their box. */
export const buttonVariants = ({ variant, size, className }: ButtonLook & { className?: string }) =>
  cn(
    'inline-flex select-none outline-none focus-visible:ring-[3px] focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45 [&_svg]:pointer-events-none [&_svg]:shrink-0',
    buttonBox({ variant, size }),
    buttonText({ variant, size }),
    ICON[size ?? 'md'],
    size?.startsWith('icon') && TOUCH,
    className,
  )

export interface ButtonProps extends ComponentProps<'button'>, ButtonLook {
  loading?: boolean
  /** shown on hover. An icon-only button shows its aria-label by itself; false: nothing */
  tooltip?: ReactNode | false
}

export function Button({ className, variant, size, loading, disabled, children, type = 'button', tooltip, ...props }: ButtonProps) {
  const button = (
    <button type={type} className={buttonVariants({ variant, size, className })} disabled={disabled || loading} aria-busy={loading || undefined} {...props}>
      {loading ? <Spinner className="size-4" /> : null}
      {children}
    </button>
  )
  const hint = tooltip === false ? null : (tooltip ?? (size?.startsWith('icon') ? props['aria-label'] : null))
  return hint ? <Tooltip label={hint}>{button}</Tooltip> : button
}
