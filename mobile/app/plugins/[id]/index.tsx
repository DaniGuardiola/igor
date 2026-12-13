import { useLocalSearchParams } from 'expo-router'
import { useEffect } from 'react'
import { ApiError, humanError } from '@client/api'
import { useConnector } from '@client/queries'
import { PluginView } from '@screens/plugins/page'
import { back, Empty, go, LoadError, Page, Skeleton, View } from '@ui'

export default function Plugin() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const q = useConnector(id)
  const isGone = q.error instanceof ApiError && q.error.status === 404
  const c = q.data
  // disconnected or removed while it's looked at
  const left = isGone && !!c
  useEffect(() => {
    if (left) back()
  }, [left])
  const at = `/plugins/${encodeURIComponent(id)}`
  return (
    <Page>
      {c ? (
        <PluginView key={c.id} c={c} onConnect={(again) => go(`${at}/connect${again ? '?again=1' : ''}`)} onEdit={() => go(`/web?path=${encodeURIComponent(`${at}?edit=1`)}`)} />
      ) : isGone ? (
        <Empty title="This plugin isn’t here any more" />
      ) : q.error ? (
        <LoadError text={humanError(q.error)} onRetry={() => void q.refetch()} loading={q.isFetching} />
      ) : (
        <View className="gap-6">
          <Skeleton className="size-16 rounded-[20px]" />
          <Skeleton className="h-48 rounded-2xl" />
        </View>
      )}
    </Page>
  )
}
