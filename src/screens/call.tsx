// What was said in a voice call, and what it led to. While it's on, it's written as they talk.
import { useMemo } from 'react'
import type { Agent } from '@shared/types'
import { buildTimeline } from '@client/timeline'
import type { ThreadController } from '@client/use-thread'
import { Button, LoadError, Skeleton, Text, View } from '@ui'
import { ChatItem } from './chat/item'

export function CallStory({ agent, thread }: { agent: Agent; thread: ThreadController }) {
  const { state } = thread
  // the page says when it was
  const items = useMemo(
    () =>
      buildTimeline(state)
        .filter((i) => i.kind !== 'day')
        .map((i) => ('showsSource' in i ? { ...i, showsSource: false } : i)),
    [state],
  )
  if (thread.loadError) return <LoadError text={thread.loadError} onRetry={thread.reload} />
  if (!state.loaded)
    return (
      <View className="gap-2.5" label="Loading">
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-9/12" />
      </View>
    )
  return (
    <View className="gap-0">
      {state.hasMore ? (
        <View className="items-center">
          <Button variant="quiet" size="sm" onPress={() => void thread.loadOlder()}>
            Show earlier
          </Button>
        </View>
      ) : null}
      {items.length ? items.map((item) => <ChatItem key={item.key} item={item} thread={thread} agent={agent} />) : <Text className="text-[15px] text-muted-foreground">Nothing was said yet.</Text>}
    </View>
  )
}
