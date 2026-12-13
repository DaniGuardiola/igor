// What an assistant remembers: their own notes and the ones everybody shares, the last changed first.
import { useDeferredValue, useState } from 'react'
import type { Agent, MemoryFile } from '@shared/types'
import { api, humanError } from '@client/api'
import { formatRelative } from '@client/format'
import { useMemory } from '@client/queries'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button, Empty, Expand, Input, Link, LoadError, Segmented, Skeleton, Text, View } from '@ui'
import { Plus } from '@ui/icons'
import { LIST } from '../look'

type Whose = 'all' | MemoryFile['scope']

/** Who igor's owner is has a page of its own. */
const ABOUT = 'shared/USER.md'

export interface Looking {
  query: string
  whose: Whose
}

/** `looking` is kept outside, so that it's still there after a look at a note. `onNew`: it's made; it opens. */
export function Memory({ agent, looking, onLook, onNew }: { agent: Agent; looking: Looking; onLook: (l: Looking) => void; onNew: (path: string) => void }) {
  const query = useDeferredValue(looking.query.trim())
  const all = useMemory(agent.id)
  const found = useMemory(agent.id, query)
  const [making, setMaking] = useState(false)
  if (!all.data) return all.error ? <LoadError text={humanError(all.error)} onRetry={() => void all.refetch()} loading={all.isFetching} /> : <Skeleton className="mt-4 h-96 rounded-2xl" />
  const isMixed = new Set(all.data.map((n) => n.scope)).size > 1
  const notes = (found.data ?? []).filter((n) => !isMixed || looking.whose === 'all' || n.scope === looking.whose).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return (
    <View className="gap-3 pt-4">
      <View>
        <View className="flex-row items-center gap-2">
          <View className="min-w-0 flex-1">
            <Input value={looking.query} onChange={(q) => onLook({ ...looking, query: q })} label="Search" placeholder="Search" />
          </View>
          <Button variant="outline" size="icon" icon={Plus} label="New note" onPress={() => setMaking(!making)} />
        </View>
        <View className="-mx-1">
          <Expand open={making}>
            <NewNote agent={agent} onNew={onNew} />
          </Expand>
        </View>
      </View>
      {isMixed ? (
        <View className="flex-row">
          <Segmented
            label="Whose"
            value={looking.whose}
            onChange={(whose) => onLook({ ...looking, whose })}
            options={[
              { value: 'all', label: 'All' },
              { value: 'agent', label: agent.name },
              { value: 'shared', label: 'Shared' },
            ]}
          />
        </View>
      ) : null}
      {notes.length ? (
        <View className={LIST}>
          {notes.map((n) => (
            <Link
              key={n.path}
              href={n.path === ABOUT ? '/settings/you' : `/a/${encodeURIComponent(agent.slug)}/settings/memory?note=${encodeURIComponent(n.path)}`}
              className="-mt-px gap-0.5 border-t border-border px-4 py-2.5 hover:bg-accent/50 focus-visible:ring-inset"
            >
              <View className="flex-row items-baseline gap-3">
                <Text className="min-w-0 flex-1 truncate text-[14px] font-medium">{n.path === ABOUT ? 'About you' : n.title}</Text>
                <Text className="shrink-0 text-[12px] text-subtle-foreground">{formatRelative(n.updatedAt)}</Text>
              </View>
              {n.line ? <Text className="truncate text-[13px] text-muted-foreground">{n.line}</Text> : null}
            </Link>
          ))}
        </View>
      ) : (
        <Empty title={query ? 'Nothing found' : 'No notes yet'} />
      )}
    </View>
  )
}

function NewNote({ agent, onNew }: { agent: Agent; onNew: (path: string) => void }) {
  const qc = useQueryClient()
  const [title, setTitle] = useState('')
  const make = useMutation({
    mutationFn: () => api.newMemoryFile({ title: title.trim(), scope: 'agent', agentId: agent.id }),
    onSuccess: (note) => {
      void qc.invalidateQueries({ queryKey: ['memory'] })
      onNew(note.path)
    },
  })
  const submit = () => {
    if (title.trim() && !make.isPending) make.mutate()
  }
  return (
    <View className="flex-row items-center gap-2 px-1 pt-3 pb-1">
      <View className="min-w-0 flex-1">
        <Input value={title} onChange={setTitle} label="Title" placeholder="Title" autoFocus onSubmit={submit} />
      </View>
      <Button onPress={submit} loading={make.isPending} disabled={!title.trim()}>
        Create
      </Button>
    </View>
  )
}
