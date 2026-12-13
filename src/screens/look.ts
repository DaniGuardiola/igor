// How buttons and tones look, in every app. The box and its text are apart: on a phone text doesn't take its box's colour.
import { cva, type VariantProps } from 'class-variance-authority'

export const buttonBox = cva('shrink-0 flex-row items-center justify-center gap-2 rounded-full transition-[background-color,color,box-shadow,opacity,transform] duration-150 active:scale-[0.98]', {
  variants: {
    variant: {
      primary: 'bg-primary shadow-soft hover:bg-primary/88',
      secondary: 'bg-secondary hover:bg-accent',
      outline: 'border border-border-strong bg-card shadow-soft hover:bg-accent',
      ghost: 'hover:bg-accent',
      quiet: 'hover:bg-accent',
      destructive: 'bg-destructive shadow-soft hover:bg-destructive/90',
      'destructive-ghost': 'hover:bg-destructive-soft',
      brand: 'bg-brand shadow-soft hover:bg-brand/90',
    },
    size: {
      xs: 'h-7 px-2.5',
      sm: 'h-8 px-3',
      md: 'h-9 px-4',
      lg: 'h-11 px-5',
      icon: 'size-9',
      'icon-sm': 'size-8',
      'icon-xs': 'size-7',
    },
  },
  defaultVariants: { variant: 'primary', size: 'md' },
})

export const buttonText = cva('font-medium whitespace-nowrap', {
  variants: {
    variant: {
      primary: 'text-primary-foreground',
      secondary: 'text-secondary-foreground',
      outline: 'text-foreground',
      ghost: 'text-foreground',
      quiet: 'text-muted-foreground hover:text-foreground',
      destructive: 'text-white',
      'destructive-ghost': 'text-destructive',
      brand: 'text-brand-foreground',
    },
    size: { xs: 'text-[12.5px]', sm: 'text-[13px]', md: 'text-sm', lg: 'text-[15px]', icon: '', 'icon-sm': '', 'icon-xs': '' },
  },
  defaultVariants: { variant: 'primary', size: 'md' },
})

export type ButtonLook = VariantProps<typeof buttonBox>

/** The box around rows. */
export const LIST = 'overflow-hidden rounded-2xl border border-border bg-card shadow-soft'

export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'brand'

export const tones: Record<Tone, { box: string; text: string; dot: string }> = {
  neutral: { box: 'bg-muted', text: 'text-muted-foreground', dot: 'bg-subtle-foreground' },
  success: { box: 'bg-success-soft', text: 'text-success', dot: 'bg-success' },
  warning: { box: 'bg-warning-soft', text: 'text-warning-foreground', dot: 'bg-warning' },
  danger: { box: 'bg-destructive-soft', text: 'text-destructive', dot: 'bg-destructive' },
  brand: { box: 'bg-brand-soft', text: 'text-brand-text', dot: 'bg-brand' },
}
