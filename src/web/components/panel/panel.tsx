import { ArrowLeft, CalendarClock, Layers, ListTodo, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import type { Agent } from '@shared/types'
import { Background } from '@screens/panel/background'
import { Later, PlanView, usePlan } from '@screens/panel/later'
import { Todos } from '@screens/panel/todos'
import { Button } from '../ui/button'
import { Sheet } from '../ui/dialog'
import { Segmented, tabId } from '../ui/segmented'
import type { PanelPlace } from './use-panel'

const TABS = [
  { value: 'background', label: 'Background', icon: Layers },
  { value: 'later', label: 'Later', icon: CalendarClock },
  { value: 'todos', label: 'Todos', icon: ListTodo },
] as const

const ID = 'panel'

/** What an assistant does by itself, beside its chat where there's room; on a phone, a page over it. */
export function Panel({ agent, place }: { agent: Agent; place: PanelPlace }) {
  const inside = place.tab ? <Inside agent={agent} place={place} /> : null
  if (place.look === 'page')
    return (
      <AnimatePresence initial={false}>
        {inside ? (
          <motion.div
            initial={{ x: 32, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 32, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.32, 0.72, 0, 1] }}
            className="absolute inset-0 z-20 flex flex-col bg-background"
          >
            {inside}
          </motion.div>
        ) : null}
      </AnimatePresence>
    )
  return (
    <Sheet open={!!inside} onOpenChange={(o) => !o && place.close()} side="right" docked={place.look === 'docked'} title={`${agent.name}: background, later and todos`} className="w-[360px]">
      {inside}
    </Sheet>
  )
}

function Inside({ agent, place }: { agent: Agent; place: PanelPlace }) {
  const plan = usePlan(agent.id, place.open)
  const tab = plan ? 'later' : place.tab!
  const isPage = place.look === 'page'
  return (
    <>
      <div className="shrink-0 pt-safe">
        <div className="top-bar flex h-14 items-center gap-2 px-2">
          {plan || isPage ? (
            <Button key={plan ? 'list' : 'chat'} variant="quiet" size="icon" aria-label="Back" tooltip={false} autoFocus={!!plan && place.fromList} onClick={plan ? place.toList : place.close}>
              <ArrowLeft strokeWidth={1.75} />
            </Button>
          ) : null}
          {plan ? (
            <h2 className="line-clamp-2 min-w-0 flex-1 text-[15px] leading-tight font-semibold tracking-tight break-words">{plan.title}</h2>
          ) : (
            <Segmented kind="tabs" panel={ID} label="Panel" value={tab} onChange={place.show} options={[...TABS]} compact className="min-w-0 flex-1" />
          )}
          {isPage ? null : (
            <Button variant="quiet" size="icon-sm" aria-label="Close" tooltip={false} onClick={place.close}>
              <X />
            </Button>
          )}
        </div>
      </div>
      <Scroller key={plan ? place.open : tab} place={`${agent.id} ${place.open ?? tab}`} tab={plan ? undefined : tab}>
        {plan ? (
          <PlanView agent={agent} plan={plan} onGone={place.toList} />
        ) : tab === 'background' ? (
          <Background agent={agent} />
        ) : tab === 'later' ? (
          <Later agent={agent} onOpen={place.openOne} />
        ) : (
          <Todos agent={agent} />
        )}
      </Scroller>
    </>
  )
}

/** how far each list was scrolled */
const scrolled = new Map<string, number>()

function Scroller({ place, tab, children }: { place: string; tab?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    box.current!.scrollTop = scrolled.get(place) ?? 0
  }, [place])
  return (
    <div
      ref={box}
      id={ID}
      {...(tab ? { role: 'tabpanel', 'aria-labelledby': tabId(ID, tab) } : {})}
      onScroll={(e) => scrolled.set(place, e.currentTarget.scrollTop)}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pt-2 pb-[max(24px,env(safe-area-inset-bottom))] scrollbar-thin"
    >
      {children}
    </div>
  )
}
