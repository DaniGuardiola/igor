// Where the panel is: in the chat's address (?panel=later&open=<id>), and docked beside the chat it stays from one chat to the next.
import { useNavigate, useRouter, useSearch } from '@tanstack/react-router'
import { useState } from 'react'
import { useMedia } from '@web/lib/media'
import { readLocal, writeLocal } from '@web/lib/storage'
import type { PanelTab } from '@web/router'

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** how many steps back the chat without the panel is */
    over?: number
    /** one step back is the list this was opened from */
    fromList?: boolean
  }
}

const LAST = 'igor.panel.last'
const DOCKED = 'igor.panel.docked'

export function usePanel(slug: string) {
  const search = useSearch({ from: '/shell/a/$slug' })
  const isWide = useMedia('(width >= 80rem)')
  const isPhone = useMedia('(width < 40rem)')
  const navigate = useNavigate()
  const { history } = useRouter()
  const [kept, setKept] = useState(() => readLocal(DOCKED) as PanelTab | null)

  const keep = (tab: PanelTab | null) => {
    if (tab) writeLocal(LAST, tab)
    if (!isWide) return
    writeLocal(DOCKED, tab)
    setKept(tab)
  }
  const go = (to: { panel?: PanelTab; open?: string }, how: { replace?: boolean; state?: { over?: number; fromList?: boolean } | true }) =>
    void navigate({ to: '/a/$slug', params: { slug }, search: (now) => ({ ...(now.m ? { m: now.m } : {}), ...to }), ...how })

  const tab = search.panel ?? (isWide ? kept : null)
  // as it is when something is pressed: what is on its way out can still get a second press, and one Back too many leaves the chat
  const here = () => history.location.state

  return {
    tab,
    open: search.panel ? search.open : undefined,
    fromList: here().fromList,
    look: isWide ? ('docked' as const) : isPhone ? ('page' as const) : ('sheet' as const),
    show(next: PanelTab = (readLocal(LAST) as PanelTab | null) ?? 'background') {
      keep(next)
      // docked it is a part of the page, else Back closes it
      if (tab || isWide) go({ panel: next }, { replace: true, state: true })
      else go({ panel: next }, { state: { over: 1 } })
    },
    openOne(id: string) {
      const { over = 0 } = here()
      go({ panel: tab ?? 'later', open: id }, { state: { over: over && over + 1, fromList: true } })
    },
    /** from one thing to the list */
    toList() {
      if (here().fromList) history.back()
      else go({ panel: tab ?? 'later' }, { replace: true, state: true })
    },
    close() {
      keep(null)
      const { over = 0 } = here()
      if (over && !isWide) history.go(-over)
      else go({}, { replace: true })
    },
  }
}

export type PanelPlace = ReturnType<typeof usePanel>
