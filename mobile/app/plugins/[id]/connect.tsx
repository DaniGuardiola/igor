import { useLocalSearchParams } from 'expo-router'
import { usePlugins } from '@client/plugins'
import { useConnectors } from '@client/queries'
import { ConnectApp, stopConnecting } from '@screens/connect/app'
import { Moment } from '@screens/connect/parts'
import { Empty } from '@ui'
import { ConnectingPage } from '../../../src/connecting-page'

export default function ConnectPlugin() {
  const { id, again } = useLocalSearchParams<{ id: string; again?: string }>()
  const connectors = useConnectors().data
  const plugins = usePlugins().data
  const app = connectors?.find((c) => c.id === id) ?? plugins?.find((p) => p.id === id)
  return (
    <ConnectingPage key={id} stop={() => stopConnecting(id)}>
      {(done) => (app ? <ConnectApp app={app} again={!!again} onDone={done} /> : connectors && plugins ? <Empty title="This plugin isn’t here any more" /> : <Moment />)}
    </ConnectingPage>
  )
}
