import { useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { PluginList, type Place } from '@screens/plugins/list'
import { Button, go, Page } from '@ui'
import { Plus } from '@ui/icons'

/** One of their own is a page of igor's. */
const own = () => go(`/web?path=${encodeURIComponent('/plugins?add=1')}`)

export default function Plugins() {
  // /plugins?add=1 is where an assistant's card leads
  const { add } = useLocalSearchParams<{ add?: string }>()
  const [place] = useState<Place>({ query: '', yours: [], rest: [] })
  useEffect(() => {
    if (add) own()
  }, [add])
  return (
    <Page title="Plugins" actions={<Button variant="quiet" size="icon" icon={Plus} label="Your own" onPress={own} />}>
      <PluginList place={place} onConnect={(app) => go(`/plugins/${encodeURIComponent(app.id)}/connect`)} onOwn={own} />
    </Page>
  )
}
