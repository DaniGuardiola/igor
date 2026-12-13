// One note: its title on top, and the text. An assistant may write in it at the same time.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, humanError } from '@client/api'
import { host } from '@client/host'
import { keys } from '@client/queries'
import { both, joinNote, splitNote, theirsIn, useTyped } from '@client/typed'
import { Button, Confirm, Input, Icon, Link, LoadError, SaveBar, Skeleton, Text, TextArea, View } from '@ui'
import { History, Trash2 } from '@ui/icons'
import { Theirs } from '../theirs'

const PLAIN = 'border-transparent bg-transparent px-0 shadow-none focus:border-transparent focus:ring-0'

type Part = { value: string; onChange: (text: string) => void; autoFocus?: boolean }

const Title = ({ placeholder = 'Title', ...part }: Part & { placeholder?: string }) => (
  <Input label="Title" placeholder={placeholder} className={`${PLAIN} h-12 text-[22px] font-semibold tracking-tight sm:text-[22px]`} {...part} />
)
const Body = (part: Part) => <TextArea label="Note" className={`${PLAIN} min-h-64 py-1`} {...part} />

/** It isn't there until it's saved. `onMade`: then it opens. */
export function NewNote({ agentId, onMade }: { agentId: string; onMade: (path: string) => void }) {
  const qc = useQueryClient()
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const make = useMutation({
    mutationFn: () => {
      // without a title its first line is that, or how it begins
      const [first = '', ...rest] = text.trim().replace(/^#+ +/, '').split('\n')
      const note = title.trim() ? { title, text } : first.length > 80 ? { title: `${first.slice(0, 80)}…`, text } : { title: first, text: rest.join('\n').trim() }
      return api.newMemoryFile({ ...note, scope: 'agent', agentId })
    },
    onSuccess: (note) => {
      void qc.invalidateQueries({ queryKey: ['memory'] })
      onMade(note.path)
    },
  })
  return (
    <View className="pt-2">
      <Title value={title} onChange={setTitle} autoFocus />
      <Body value={text} onChange={setText} />
      <SaveBar
        show={!!(title + text).trim()}
        saving={make.isPending}
        onSave={() => make.mutate()}
        onDiscard={() => {
          setTitle('')
          setText('')
        }}
      />
    </View>
  )
}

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
  const [title, body] = splitNote(text)
  const store = (next: string, over: string) => save.mutate({ text: next, was: over }, { onSuccess: () => (next === text ? typed.saved(next) : typed.drop()) })
  return (
    <View className="pt-2">
      <Title value={title ?? ''} onChange={(t) => typed.set(joinNote(t, body))} placeholder={path.split('/').pop()!.replace(/\.md$/, '')} />
      {theirs === null ? null : <Theirs text={theirs} />}
      <Body value={body} onChange={(b) => typed.set(joinNote(title, b))} autoFocus={!body.trim()} />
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
