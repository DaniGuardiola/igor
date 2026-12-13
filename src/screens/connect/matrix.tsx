import { useEffect, useEffectEvent } from 'react'
import type { MatrixAccount } from '@shared/types'
import { useConnectMatrix } from '@client/connecting'
import { Steps } from './flow'
import { Connected, IconTile } from './parts'

/** `origin`: where this app is. `again`: the account that needs a new sign-in. `onAdded`: it's there, before it has said so. */
export function ConnectMatrix({ origin, again, onAdded, onDone }: { origin: string; again?: string; onAdded?: (a: MatrixAccount) => void; onDone: () => void }) {
  const { added, connecting } = useConnectMatrix(origin, again)
  const tell = useEffectEvent((a: MatrixAccount) => onAdded?.(a))
  const there = connecting.done ? added : null
  useEffect(() => {
    if (there) tell(there)
  }, [there?.id])
  return (
    <Steps
      emblem={<IconTile name="/matrix.svg" />}
      connecting={connecting}
      well={connecting.done}
      connected={connecting.done && added ? <Connected name="Matrix" account={added.userId} onSeen={onDone} /> : null}
    />
  )
}
