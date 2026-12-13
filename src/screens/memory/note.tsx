// One note: its title on top, and the text. An assistant may write in it at the same time.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, humanError } from '@client/api'
import { host } from '@client/host'
import { keys } from '@client/queries'
import { both, theirsIn, useTyped } from '@client/typed'
import { Button, Confirm, Input, Icon, Link, LoadError, SaveBar, Skeleton, Text, TextArea, View } from '@ui'
import { History, Trash2 } from '@ui/icons'
import { Theirs } from '../theirs'

/** Its first line is the title, when that's a heading. */
function split(text: string): [title: string | null, body: string] {
  const m = text.match(/^\s*# ?(.*)(?:\n+|$)/)
  return m ? [m[1]!, text.slice(m[0].length)] : [null, text]
}
const joined = (title: string | null, body: string) => (title === null ? body : `# ${title}\n\n${body}`)

const PLAIN = 'border-transparent bg-transparent px-0 shadow-none focus:border-transparent focus:ring-0'

/** `onGone`: it's deleted */
export function Note({ path, onGone }: { path: string; onGone: () => void }) {
  const qc = useQueryClient()
  const file = useQuery({ queryKey: keys.memoryFile(path), queryFn: () => api.memoryFile(path) })
  const typed = useTyped(file.data?.content ?? '')
  const [theirs, setTheirs] = useState<string | null>(null)
  const [asked, setAsked] = useState(false)
  const save = useMutation({
    mutationFn: ({ text, was }: { text: string; was: string }) => api.saveMemoryFile(path, text, was),
    onError: (e) => {
      const now = theirsIn(e)
      setTheirs(now)
      if (now === null) host.error(humanError(e))
      else qc.setQueryData(keys.memoryFile(path), { path, content: now })
    },
    onSuccess: (_, { text }) => {
      setTheirs(null)
      qc.setQueryData(keys.memoryFile(path), { path, content: text })
      void qc.invalidateQueries({ queryKey: ['memory'] })
    },
  })
  const remove = useMutation({
    mutationFn: () => api.deleteMemoryFile(path),
    onSuccess: () => {
      typed.drop()
      void qc.invalidateQueries({ queryKey: ['memory'] })
      onGone()
    },
  })
  if (!file.data) return file.error ? <LoadError text={humanError(file.error)} onRetry={() => void file.refetch()} loading={file.isFetching} /> : <Skeleton className="mt-4 h-96 rounded-2xl" />

  const { text, was } = typed
  const [title, body] = split(text)
  const store = (next: string, over: string) => save.mutate({ text: next, was: over }, { onSuccess: () => (next === text ? typed.saved(next) : typed.drop()) })
  return (
    <View className="pt-2">
      <Input
        value={title ?? ''}
        onChange={(t) => typed.set(joined(t, body))}
        label="Title"
        placeholder={path.split('/').pop()!.replace(/\.md$/, '')}
        className={`${PLAIN} h-12 text-[22px] font-semibold tracking-tight sm:text-[22px]`}
      />
      {theirs === null ? null : <Theirs text={theirs} />}
      <TextArea value={body} onChange={(b) => typed.set(joined(title, b))} label="Note" autoFocus className={`${PLAIN} min-h-64 py-1`} />
      <View className="mt-4 flex-row items-center gap-1 border-t border-border pt-3">
        <Link href={`/computer?tab=files&path=${encodeURIComponent(path)}&history=1`} className="h-8 flex-row items-center gap-2 rounded-full px-3 hover:bg-accent">
          <Icon of={History} className="size-4 text-muted-foreground" />
          <Text className="text-[13px] font-medium text-muted-foreground">History</Text>
        </Link>
        <Button variant="destructive-ghost" size="sm" icon={Trash2} onPress={() => setAsked(true)}>
          Delete
        </Button>
      </View>
      <SaveBar
        show={typed.dirty}
        saving={save.isPending}
        onSave={() => store(text, theirs ?? was)}
        onBoth={theirs === null ? undefined : () => store(both(was, theirs, text), theirs)}
        onDiscard={() => {
          typed.drop()
          setTheirs(null)
        }}
      />
      <Confirm open={asked} onClose={() => setAsked(false)} title="Delete this note?" action="Delete" destructive loading={remove.isPending} onConfirm={() => remove.mutate()} />
    </View>
  )
}
