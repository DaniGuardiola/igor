// STAND-IN until mob-client is merged: take that branch's file.
import { cva, type VariantProps } from 'class-variance-authority'

export const buttonVariants = cva('shrink-0 items-center justify-center gap-2 rounded-full font-medium', {
  variants: {
    variant: {
      primary: 'bg-primary text-primary-foreground shadow-soft',
      secondary: 'bg-secondary text-secondary-foreground',
      outline: 'border border-border-strong bg-card text-foreground shadow-soft',
      ghost: 'text-foreground',
      quiet: 'text-muted-foreground',
      destructive: 'bg-destructive text-white shadow-soft',
      'destructive-ghost': 'text-destructive',
      brand: 'bg-brand text-white shadow-soft',
    },
    size: { xs: 'h-7 px-2.5 text-[12.5px]', sm: 'h-8 px-3 text-[13px]', md: 'h-9 px-4 text-sm', lg: 'h-11 px-5 text-[15px]', icon: 'size-9', 'icon-sm': 'size-8', 'icon-xs': 'size-7' },
  },
  defaultVariants: { variant: 'primary', size: 'md' },
})
export type ButtonLook = VariantProps<typeof buttonVariants>
