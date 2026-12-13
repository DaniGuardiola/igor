import { useLocation, useNavigate, useSearch } from '@tanstack/react-router'
import { Plus } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { PluginList, type Place } from '@screens/plugins/list'
import type { ConnectorInfo, PluginInfo } from '@shared/types'
import { AddOwnDialog } from '@web/components/own-plugin'
import { ConnectAppDialog } from '@web/components/setup/connect-screen'
import { PageHeader } from '@web/components/shell/app-shell'
import { Button } from '@web/components/ui/button'
import { useTitle } from '@web/lib/title'

/** The list as it was left, by its place in the tab's history: Back finds it there. */
const places = new Map<string, Place & { top: number }>()
const placeOf = (key: string) => {
  const place = places.get(key) ?? { query: '', yours: [], rest: [], top: 0 }
  places.set(key, place)
  return place
}

export function PluginsPage() {
  useTitle('Plugins')
  const navigate = useNavigate()
  const key = useLocation({ select: (l) => l.state.__TSR_key ?? '' })
  // /plugins?add=1 is where an assistant's card leads
  const { add } = useSearch({ from: '/shell/plugins' })
  const [own, setOwn] = useState(false)
  const [app, setApp] = useState<ConnectorInfo | PluginInfo | null>(null)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        actions={
          <Button variant="quiet" size="icon" aria-label="Your own" onClick={() => setOwn(true)}>
            <Plus />
          </Button>
        }
      >
        <h1 className="text-[15px] font-semibold tracking-tight">Plugins</h1>
      </PageHeader>
      <Body key={key} place={placeOf(key)} onConnect={setApp} onOwn={() => setOwn(true)} />
      {app ? <ConnectAppDialog app={app} onClose={() => setApp(null)} /> : null}
      {own || add ? (
        <AddOwnDialog
          onClose={() => {
            setOwn(false)
            if (add) void navigate({ to: '/plugins', search: {}, replace: true })
          }}
          onDone={(id) => void navigate({ to: '/plugins/$id', params: { id }, replace: !!add })}
        />
      ) : null}
    </div>
  )
}

function Body({ place, ...on }: { place: Place & { top: number }; onConnect: (app: ConnectorInfo | PluginInfo) => void; onOwn: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    ref.current!.scrollTop = place.top
  }, [place])
  return (
    <div ref={ref} onScroll={(e) => (place.top = e.currentTarget.scrollTop)} className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
      <div className="mx-auto w-full max-w-[680px] px-4 pt-2 pb-16 sm:px-6 sm:pt-4">
        <PluginList place={place} {...on} />
      </div>
    </div>
  )
}
