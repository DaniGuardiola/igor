// Settings → Providers: whose models the assistants think with, and on whose account.
import type { BrainStatus } from '@shared/types'
import { humanError } from '@client/api'
import { accountLine, brainTrouble, endsSoon, isConnected } from '@client/brains'
import { useBrains } from '@client/queries'
import { BrainLogo, LoadError, Row, Skeleton, Text, View } from '@ui'
import { LIST } from '../look'

/** `onOpen`: `again` wants a new sign-in from one that's signed in */
export function Providers({ onOpen }: { onOpen: (b: BrainStatus, again: boolean) => void }) {
  const brains = useBrains()
  if (!brains.data)
    return brains.error ? <LoadError text={humanError(brains.error)} onRetry={() => void brains.refetch()} loading={brains.isFetching} /> : <Skeleton className="mt-4 h-28 rounded-2xl" />
  return (
    <View className={`mt-4 ${LIST}`}>
      {brains.data.map((b) => {
        const ends = endsSoon(b)
        const trouble = isConnected(b) ? (ends ? `Sign in again by ${ends}` : brainTrouble(b)) : null
        return (
          <Row key={b.id} title={b.name} detail={accountLine(b) ?? undefined} icon={<BrainLogo id={b.id} className="size-5 shrink-0" />} onPress={() => onOpen(b, !!ends)}>
            {trouble ? <Text className="max-w-[45%] text-right text-[13px] text-warning-foreground">{trouble}</Text> : isConnected(b) ? null : 'Connect'}
          </Row>
        )
      })}
    </View>
  )
}
