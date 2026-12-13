import { useConnectMatrix } from '@client/connecting'
import { Steps } from './flow'
import { Connected, IconTile } from './parts'

/** `origin`: where this app is. `again`: the account that needs a new sign-in */
export function ConnectMatrix({ origin, again, onDone }: { origin: string; again?: string; onDone: () => void }) {
  const { added, connecting } = useConnectMatrix(origin, again)
  return (
    <Steps
      emblem={<IconTile name="/matrix.svg" />}
      connecting={connecting}
      well={connecting.done}
      connected={connecting.done && added ? <Connected name="Matrix" account={added.userId} onSeen={onDone} /> : null}
    />
  )
}
