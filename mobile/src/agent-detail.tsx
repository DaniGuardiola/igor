import type { UseQueryResult } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { humanError } from '@client/api'
import type { AgentDetail } from '@shared/api'
import { LoadError, Skeleton, View } from '@ui'

/** `children` once it's there */
export const Detail = ({ of: { data, error, refetch, isFetching }, children }: { of: UseQueryResult<AgentDetail>; children: (d: AgentDetail) => ReactNode }) =>
  data ? (
    children(data)
  ) : error ? (
    <LoadError text={humanError(error)} onRetry={() => void refetch()} loading={isFetching} />
  ) : (
    <View className="gap-4 pt-4">
      <Skeleton className="h-24 rounded-2xl" />
      <Skeleton className="h-80 rounded-2xl" />
    </View>
  )
