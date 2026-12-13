import type { ReactNode } from 'react'
import { cn } from '@client/format'

interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  disabled?: boolean
  className?: string
}

const Look = ({ checked }: { checked: boolean }) => (
  <span data-switch="" className={cn('flex h-[22px] w-[38px] shrink-0 rounded-full p-[2px] transition-colors duration-200', checked ? 'bg-success' : 'bg-off')}>
    <span className={cn('size-[18px] rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/0.2)] transition-transform duration-200 ease-out', checked && 'translate-x-4')} />
  </span>
)

const FOCUS = 'outline-none focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-50'

export const Switch = ({ checked, onChange, label, disabled, className }: SwitchProps) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={cn('relative shrink-0 rounded-full pointer-coarse:after:absolute pointer-coarse:after:-inset-x-1 pointer-coarse:after:-inset-y-[11px]', FOCUS, className)}
  >
    <Look checked={checked} />
  </button>
)

interface SwitchRowProps extends Omit<SwitchProps, 'label' | 'className'> {
  title: string
  /** a quieter line under the title */
  detail?: string
  icon?: ReactNode
}

/** The whole row is the switch. In a box with a border, the first row's line is under the box's own. */
export const SwitchRow = ({ title, detail, icon, checked, onChange, disabled }: SwitchRowProps) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={cn('-mt-px flex min-h-13 w-full items-center gap-3 border-t px-4 py-2.5 text-left transition-colors hover:bg-accent/50 focus-visible:ring-inset', FOCUS)}
  >
    {icon}
    <span className="min-w-0 flex-1">
      <span className="block text-[14px] font-medium">{title}</span>
      {detail ? <span className="block text-[12.5px] text-muted-foreground">{detail}</span> : null}
    </span>
    <Look checked={checked} />
  </button>
)
