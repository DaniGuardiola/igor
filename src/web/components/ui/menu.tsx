import { Menu as BaseMenu } from '@base-ui/react/menu'
import type { ReactElement, ReactNode } from 'react'
import { cn } from '@client/format'

export interface MenuItem {
  label: string
  icon?: ReactNode
  onSelect: () => void
  destructive?: boolean
  disabled?: boolean
}

/** A small dropdown of actions. `trigger` must forward ref and props (a Button does). */
export function Menu({ trigger, items, align = 'end' }: { trigger: ReactElement; items: (MenuItem | null | false)[]; align?: 'start' | 'end' }) {
  const list = items.filter((i): i is MenuItem => !!i)
  return (
    <BaseMenu.Root>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner align={align} sideOffset={6} className="z-[60]">
          <BaseMenu.Popup className="min-w-44 rounded-xl border bg-popover p-1 text-popover-foreground shadow-pop outline-none transition-[opacity,scale] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
            {list.map((i) => (
              <BaseMenu.Item
                key={i.label}
                disabled={i.disabled}
                onClick={i.onSelect}
                className={cn(
                  'flex h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-[13.5px] outline-none select-none data-disabled:opacity-45 data-highlighted:bg-popover-accent [&_svg]:size-4 [&_svg]:shrink-0',
                  i.destructive ? 'text-destructive' : '[&_svg]:text-muted-foreground',
                )}
              >
                {i.icon}
                {i.label}
              </BaseMenu.Item>
            ))}
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  )
}
