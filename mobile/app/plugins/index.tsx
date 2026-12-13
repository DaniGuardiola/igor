import { useLocalSearchParams } from 'expo-router'
import { useState } from 'react'
import { PluginList, type Place } from '@screens/plugins/list'
import { Button, go, Page } from '@ui'
import { Plus } from '@ui/icons'

/** One of their own is a page of igor's. */
const own = () => go(`/web?path=${encodeURIComponent('/plugins?add=1')}`)

export default function Plugins() {
  // what an assistant's card is about
  const { q = '' } = useLocalSearchParams<{ q?: string }>()
  return <List key={q} q={q} />
}

function List({ q }: { q: string }) {
  const [place] = useState<Place>({ query: q, yours: [], rest: [] })
  return (
    <Page title="Plugins" actions={<Button variant="quiet" size="icon" icon={Plus} label="Your own" onPress={own} />}>
      <PluginList place={place} onConnect={(app) => go(`/plugins/${encodeURIComponent(app.id)}/connect`)} onOwn={own} />
    </Page>
  )
}
