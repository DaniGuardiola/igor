// What this phone keeps of what igor said, so the first moment after a start isn't empty: these lists, and the end of the last
// chats (client/chat.ts). Nothing that could look answerable or was only for that moment: no approvals, files, settings, memory.
import { dehydrate, hydrate } from '@tanstack/react-query'
import Constants from 'expo-constants'
import { AppState } from 'react-native'
import { keepChats } from '@client/chat'
import { queryClient } from '@client/queries'
import { cache, getIgor } from './host'

const KEPT = ['agents', 'thread', 'tasks', 'todos', 'schedules', 'watches', 'connectors', 'profile']
const LISTS = 'lists'

// another version of the app may think of it differently
const version = String(Constants.expoConfig?.android?.versionCode)
if (cache.get('version') !== version) {
  cache.clear()
  cache.set('version', version)
}
for (const key of KEPT) queryClient.setQueryDefaults([key], { gcTime: Infinity })
hydrate(queryClient, JSON.parse(cache.get(LISTS) ?? '{}'))
// it's shown, and asked for again
void queryClient.invalidateQueries({ refetchType: 'none' })

function keep() {
  if (!getIgor()) return
  keepChats()
  cache.set(LISTS, JSON.stringify(dehydrate(queryClient, { shouldDehydrateQuery: (q) => q.state.data !== undefined && KEPT.includes(q.queryKey[0] as string) })))
}

// from the back it may not return
AppState.addEventListener('change', (state) => state === 'background' && keep())
// and it can end without going there: some time after something new, when there's nothing to draw
let soon = false
queryClient.getQueryCache().subscribe(({ type, query }) => {
  if (soon || type !== 'updated' || !KEPT.includes(query.queryKey[0] as string)) return
  soon = true
  setTimeout(() => {
    soon = false
    requestIdleCallback(keep)
  }, 5000)
})
