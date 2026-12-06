import { Switch as BaseSwitch } from '@base-ui/react/switch'
import { cn } from '@web/lib/utils'

interface SwitchProps {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  className?: string
  'aria-label'?: string
  id?: string
}

export function Switch({ checked, onCheckedChange, disabled, className, ...rest }: SwitchProps) {
  return (
    <BaseSwitch.Root
      checked={checked}
      onCheckedChange={(v) => onCheckedChange(v)}
      disabled={disabled}
      className={cn(
        'relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full bg-border-strong p-[2px] transition-colors duration-200 outline-none focus-visible:ring-[3px] focus-visible:ring-ring data-checked:bg-success data-disabled:opacity-50',
        className,
      )}
      {...rest}
    >
      <BaseSwitch.Thumb className="size-[18px] rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/0.2)] transition-transform duration-200 ease-out data-checked:translate-x-4" />
    </BaseSwitch.Root>
  )
}
