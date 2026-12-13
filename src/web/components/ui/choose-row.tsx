import { Menu as BaseMenu } from '@base-ui/react/menu'
import { Check, ChevronDown } from 'lucide-react'
import { cn } from '@client/format'

interface ChooseRowProps<T extends string> {
  title: string
  /** more about it, beside the choices */
  about?: string
  value: T
  onChange: (value: T) => void
  options: { value: T; label: string }[]
  /** what's chosen is worth a second look */
  warn?: boolean
  /** the same as the bigger one above it */
  isQuiet?: boolean
  /** under a bigger one */
  small?: boolean
}

/** The whole row opens the choice; what's chosen is at its end. In a box with a border, the first row's line is under the box's own. */
export function ChooseRow<T extends string>({ title, about, value, onChange, options, warn, isQuiet, small }: ChooseRowProps<T>) {
  const chosen = options.find((o) => o.value === value)?.label
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger
        aria-label={`${title}: ${chosen}`}
        className={cn(
          '-mt-px flex w-full items-center gap-3 border-t px-4 py-2 text-left transition-colors outline-none hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-accent/50',
          small ? 'min-h-11' : 'min-h-13',
        )}
      >
        <span className={cn('min-w-0 flex-1 text-[14px] break-words', !small && 'font-medium')}>{title}</span>
        <span className={cn('shrink-0 text-[13px]', warn ? 'font-medium text-warning-foreground' : isQuiet ? 'text-subtle-foreground' : 'text-muted-foreground')}>{chosen}</span>
        <ChevronDown className="size-3.5 shrink-0 text-subtle-foreground" />
      </BaseMenu.Trigger>
      <BaseMenu.Portal>
        <BaseMenu.Positioner align="end" sideOffset={4} className="z-[60]">
          <BaseMenu.Popup className="min-w-44 rounded-xl border bg-popover p-1 text-popover-foreground shadow-pop outline-none transition-[opacity,scale] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
            {about ? <p className="line-clamp-4 max-w-64 px-2.5 pt-1.5 pb-2 text-[12.5px] leading-snug break-words text-muted-foreground">{about}</p> : null}
            <BaseMenu.RadioGroup value={value} onValueChange={onChange}>
              {options.map((o) => (
                <BaseMenu.RadioItem
                  key={o.value}
                  value={o.value}
                  closeOnClick
                  className="flex h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-[13.5px] outline-none select-none data-highlighted:bg-popover-accent pointer-coarse:h-11"
                >
                  <span className="flex-1">{o.label}</span>
                  <BaseMenu.RadioItemIndicator>
                    <Check className="size-4 text-brand-text" strokeWidth={2.5} />
                  </BaseMenu.RadioItemIndicator>
                </BaseMenu.RadioItem>
              ))}
            </BaseMenu.RadioGroup>
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  )
}
