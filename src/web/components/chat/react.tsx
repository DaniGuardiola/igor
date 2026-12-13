// The emoji to react with: a few, and a "+" that unfolds the rest.
import { Popover } from '@base-ui/react/popover'
import { Minus, Plus, SmilePlus } from 'lucide-react'
import { useState, type KeyboardEvent } from 'react'
import { cn } from '@client/format'
import { MORE, QUICK, type Emoji } from '@client/reactions'
import { Button } from '../ui/button'
import { Expand } from '../ui/index'

interface ReactProps {
  /** the ones it has */
  chosen: string[]
  onReact: (emoji: string) => void
}

const CELL =
  'flex aspect-square items-center justify-center rounded-xl outline-none transition-[background-color,scale] duration-100 hover:bg-popover-accent focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-inset active:scale-90'
const ROW = 'grid grid-cols-7 gap-0.5 text-[22px] pointer-coarse:text-[26px]'

/** Seven in a row, so the arrow keys go up and down as they do to the sides. */
export function Emojis({ chosen, onReact }: ReactProps) {
  const [open, setOpen] = useState(false)
  const cell = ({ emoji, name }: Emoji) => (
    <button
      key={emoji}
      type="button"
      tabIndex={emoji === QUICK[0]!.emoji ? 0 : -1}
      aria-label={name}
      aria-pressed={chosen.includes(emoji)}
      onClick={() => onReact(emoji)}
      className={cn(CELL, 'aria-pressed:bg-bubble')}
    >
      {emoji}
    </button>
  )
  return (
    // over the message, what unfolds goes up: the first ones stay where they are
    <div role="group" aria-label="React" onKeyDown={onArrow} className="flex flex-col in-data-[side=top]:flex-col-reverse">
      <div className={ROW}>
        {QUICK.map(cell)}
        <button type="button" tabIndex={-1} aria-label="More" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={cn(CELL, 'text-muted-foreground')}>
          {open ? <Minus className="size-5" strokeWidth={1.75} /> : <Plus className="size-5" strokeWidth={1.75} />}
        </button>
      </div>
      <Expand open={open}>
        <div className={cn(ROW, 'pt-0.5 in-data-[side=top]:pt-0 in-data-[side=top]:pb-0.5')}>{MORE.flat().map(cell)}</div>
      </Expand>
    </div>
  )
}

/** To the next one that way, as they stand. */
function onArrow(e: KeyboardEvent<HTMLElement>) {
  const way = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[e.key]
  if (!way) return
  e.preventDefault()
  // the buttons it came from listen, too
  e.stopPropagation()
  const at = (el: Element) => {
    const { x, y, width } = el.getBoundingClientRect()
    return [x / width, y / width]
  }
  const from = at(document.activeElement!)
  const there = [...e.currentTarget.querySelectorAll('button')]
    .map((el) => ({ el, by: at(el).map((n, i) => n - from[i]!) }))
    .filter(({ by }) => (way[0] ? Math.abs(by[1]!) < 0.5 && by[0]! * way[0] > 0.5 : Math.abs(by[0]!) < 0.5 && by[1]! * way[1]! > 0.5))
    .sort((a, b) => Math.hypot(...a.by) - Math.hypot(...b.by))
  there[0]?.el.focus()
}

/** The smiley among a message's buttons. */
export function ReactButton({ chosen, onReact, tabIndex }: ReactProps & { tabIndex: number }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        render={
          <Button variant="quiet" size="icon-xs" aria-label="React" tooltip={open ? false : undefined} tabIndex={tabIndex}>
            <SmilePlus strokeWidth={2} />
          </Button>
        }
      />
      <Popover.Portal>
        <Popover.Positioner side="top" align="center" sideOffset={6} collisionPadding={8} className="z-[60]">
          <Popover.Popup className="w-[min(18rem,calc(100vw-1rem))] rounded-2xl border bg-popover p-1.5 text-popover-foreground shadow-pop outline-none transition-[opacity,scale] duration-100 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0">
            <Emojis
              chosen={chosen}
              onReact={(emoji) => {
                setOpen(false)
                onReact(emoji)
              }}
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
