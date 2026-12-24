import { useLocalSearchParams } from 'expo-router'
import { isConnected } from '@client/brains'
import { useAgents, useBrains } from '@client/queries'
import { useSaveAgent } from '@client/save-agent'
import { ConnectProvider, stopSignIn } from '@screens/connect/provider'
import { Moment } from '@screens/connect/parts'
import type { BrainId } from '@shared/types'
import { ConnectingPage } from '../../../src/connecting-page'

/** To sign in to a provider. `for`: the assistant who uses it from then on; `again`: with another account; `software`: also what it runs (settings) */
export default function Provider() {
  const { brain: id, for: agentId = '', again, software } = useLocalSearchParams<{ brain: BrainId; for?: string; again?: string; software?: string }>()
  const brains = useBrains().data
  const brain = brains?.find((b) => b.id === id)
  const agent = useAgents().data?.find((a) => a.id === agentId)
  const save = useSaveAgent(agentId)
  return (
    <ConnectingPage key={id} stop={() => stopSignIn(id)}>
      {(done) =>
        brain ? (
          <ConnectProvider
            brain={brain}
            again={!!again}
            software={!!software}
            onDone={() => {
              if (agent && isConnected(brain)) save.mutate({ brain: brain.id, model: brain.defaultModel })
              done()
            }}
          />
        ) : brains ? null : (
          <Moment />
        )
      }
    </ConnectingPage>
  )
}
