import { useEffect, useEffectEvent } from 'react'
import type { MatrixAccount } from '@shared/types'
import { useConnectMatrix } from '@client/connecting'
import { Steps } from './flow'
import { Connected, IconTile } from './parts'

interface Props {
  /** where this app is */
  origin: string
  /** the account that needs a new sign-in */
  again?: string
  /** the assistant's it's for */
  name?: string
  /** it's there, before it has said so */
  onAdded?: (a: MatrixAccount) => void
  onDone: () => void
}

export function ConnectMatrix({ origin, again, name, onAdded, onDone }: Props) {
  const { added, connecting } = useConnectMatrix(origin, { again, name })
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
