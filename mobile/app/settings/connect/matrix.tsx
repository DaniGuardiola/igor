import { useLocalSearchParams } from 'expo-router'
import { host } from '@client/host'
import { useAgents } from '@client/queries'
import { useSaveAgent } from '@client/save-agent'
import { stopConnecting } from '@screens/connect/app'
import { ConnectMatrix } from '@screens/connect/matrix'
import { ConnectingPage } from '../../../src/connecting-page'

/** A new Matrix account (`for`: the assistant who gets it), or to sign in to one again */
export default function Matrix() {
  const { for: agentId = '', again } = useLocalSearchParams<{ for?: string; again?: string }>()
  const agent = useAgents().data?.find((a) => a.id === agentId)
  const save = useSaveAgent(agentId)
  return (
    <ConnectingPage stop={() => stopConnecting('matrix')}>
      {(done) => <ConnectMatrix origin={host.address} again={again} name={agent?.name} onAdded={agent && !again ? (a) => save.mutate({ matrixBotId: a.id }) : undefined} onDone={done} />}
    </ConnectingPage>
  )
}
