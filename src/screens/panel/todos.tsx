import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { Agent, Todo } from '@shared/types'
import { dueState, parseDue } from '@shared/due'
import { browserTimezone, cn, formatDue, formatAgo } from '@client/format'
import { byDue, planActions } from '@client/plans'
import { useProfile, useTodos } from '@client/queries'
import { useNow } from '@client/use-now'
import { Appear, Button, DatePick, Empty, Expand, haptic, Icon, Input, Press, Swipe, Text, View } from '@ui'
import { Check, ChevronRight, MoreHorizontal, Plus, Trash2, X } from '@ui/icons'
import { Loaded } from './parts'

/** how long a ticked one stays where it is, to be taken back */
const STAYS = 900
const FOLDS = 220

export function Todos({ agent }: { agent: Agent }) {
  const todos = useTodos(agent.id)
  const plans = planActions(useQueryClient(), agent.id)
  const [showDone, setShowDone] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  // the ones just pressed keep their place for a moment. 'back': taken back, and igor doesn't know yet
  const [pressed, setPressed] = useState<Record<string, 'done' | 'folding' | 'back' | undefined>>({})
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const saving = useRef<Promise<unknown>>(Promise.resolve())

  const mark = (id: string, how: 'done' | 'folding' | 'back') => setPressed((p) => ({ ...p, [id]: how }))
  const settle = (id: string, how: 'folding' | 'back') => setPressed((p) => (p[id] === how ? { ...p, [id]: undefined } : p))
  const isDone = (t: Todo) => (pressed[t.id] ? pressed[t.id] !== 'back' : t.done)
  const save = (t: Todo, done: boolean) => (saving.current = saving.current.then(() => plans.changeTodo(t, { done })))
  const tick = (t: Todo) => {
    haptic()
    clearTimeout(timers.current.get(t.id))
    if (isDone(t)) {
      mark(t.id, 'back')
      void save(t, false).then(() => settle(t.id, 'back'))
      return
    }
    mark(t.id, 'done')
    const saved = save(t, true)
    const later = (ms: number, fn: () => void) => timers.current.set(t.id, setTimeout(fn, ms))
    later(STAYS, () => {
      mark(t.id, 'folding')
      later(FOLDS, () => void saved.then(() => settle(t.id, 'folding')))
    })
  }

  return (
    <Loaded what="the todos" from={[todos]}>
      {() => {
        const list = todos.data!
        const open = list.filter((t) => !t.done || pressed[t.id]).sort(byDue)
        const done = list.filter((t) => t.done && !pressed[t.id]).sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''))
        const row = (t: Todo) => {
          return (
            <Expand key={t.id} open={pressed[t.id] !== 'folding'}>
              {editing === t.id ? (
                <EditTodo
                  todo={t}
                  onChange={(patch) => void plans.changeTodo(t, patch)}
                  onClose={() => setEditing(null)}
                  onDelete={() => {
                    setEditing(null)
                    void plans.removeTodo(t)
                  }}
                />
              ) : (
                <Swipe onAway={() => void plans.removeTodo(t)}>
                  <TodoRow todo={{ ...t, done: isDone(t) }} onTick={() => tick(t)} onEdit={() => setEditing(t.id)} />
                </Swipe>
              )}
            </Expand>
          )
        }
        return (
          <View className="pt-1">
            {!list.length ? (
              <Empty title="No todos" />
            ) : !open.length ? (
              <Appear className="px-6 py-8">
                <Text className="text-center text-[14px] font-medium">All done.</Text>
              </Appear>
            ) : null}
            <View role="list">{open.map(row)}</View>
            <AddTodo onAdd={plans.addTodo} />
            {done.length ? (
              <View className="mt-3">
                <Press onPress={() => setShowDone((s) => !s)} expanded={showDone} className="group min-h-9 flex-row items-center gap-1 self-start rounded-lg px-3">
                  <View className={cn('transition-transform', showDone && 'rotate-90')}>
                    <Icon of={ChevronRight} className="size-3.5 text-subtle-foreground" strokeWidth={2} />
                  </View>
                  <Text className="text-[12.5px] font-medium text-subtle-foreground group-hover:text-foreground">{`${done.length} done`}</Text>
                </Press>
                <Expand open={showDone}>
                  <View role="list">{done.map(row)}</View>
                </Expand>
              </View>
            ) : null}
          </View>
        )
      }}
    </Loaded>
  )
}

const useZone = () => useProfile().data?.timezone ?? browserTimezone()

function TodoRow({ todo, onTick, onEdit }: { todo: Todo; onTick: () => void; onEdit: () => void }) {
  const now = useNow()
  const zone = useZone()
  const late = dueState(todo.due, zone, new Date(now)) === 'late'
  const when = todo.done ? formatAgo(todo.doneAt, now) : todo.due && formatDue(todo.due, zone, now)
  return (
    <View role="listitem" className="group flex-row items-start rounded-xl bg-background pr-1 transition-colors hover:bg-accent">
      <Press checked={todo.done} onPress={onTick} className="min-h-11 min-w-0 shrink grow basis-0 flex-row items-start gap-3 rounded-xl py-2.5 pl-3">
        <View
          className={cn(
            'mt-px size-[18px] shrink-0 items-center justify-center rounded-full border-[1.5px] transition-colors duration-200',
            todo.done ? 'border-success bg-success' : 'border-border-strong',
          )}
        >
          {todo.done ? <Icon of={Check} className="size-3 text-background" strokeWidth={3} /> : null}
        </View>
        <View className="min-w-0 flex-1">
          <Text className={cn('text-[14px] leading-snug break-words transition-colors duration-200', todo.done && 'text-muted-foreground line-through')}>{todo.text}</Text>
          {when ? <Text className={cn('text-[12.5px] text-muted-foreground', late && !todo.done && 'text-destructive')}>{when}</Text> : null}
        </View>
      </Press>
      <View className="pt-1.5">
        <Button variant="quiet" size="icon-sm" icon={MoreHorizontal} label={`Change “${todo.text}”`} onPress={onEdit} />
      </View>
    </View>
  )
}

function EditTodo({ todo, onChange, onClose, onDelete }: { todo: Todo; onChange: (patch: { text?: string; due?: string | null }) => void; onClose: () => void; onDelete: () => void }) {
  const [text, setText] = useState(todo.text)
  const words = useRef(text)
  // saved when it's left, whichever way
  useEffect(
    () => () => {
      const now = words.current.trim()
      if (now && now !== todo.text) onChange({ text: now })
    },
    [],
  )
  const write = (now: string) => {
    words.current = now
    setText(now)
  }
  const remove = () => {
    words.current = ''
    onDelete()
  }
  return (
    <View className="my-1 gap-2 rounded-xl bg-muted/70 p-2">
      <Input label="Todo" value={text} onChange={write} onSubmit={onClose} autoFocus />
      <View className="flex-row flex-wrap items-center gap-1.5">
        <Day due={todo.due} onChange={(due) => onChange({ due })} />
        <View className="ml-auto flex-row items-center gap-1">
          <Button variant="quiet" size="icon-sm" icon={Trash2} label="Delete" onPress={remove} />
          <Button size="sm" onPress={onClose}>
            Save
          </Button>
        </View>
      </View>
    </View>
  )
}

/** The last row: a line to write in. Enter adds it, and the next one can follow. */
function AddTodo({ onAdd }: { onAdd: (todo: { text: string; due: string | null }) => Promise<boolean> }) {
  const [text, setText] = useState('')
  const [due, setDue] = useState<string | null>(null)
  const add = async () => {
    const todo = { text: text.trim(), due }
    if (!todo.text) return
    setText('')
    setDue(null)
    if (await onAdd(todo)) return
    setText(todo.text)
    setDue(todo.due)
  }
  return (
    <View className="px-3">
      <View className="flex-row items-center gap-3">
        <Icon of={Plus} className="size-[18px] shrink-0 text-subtle-foreground" />
        <View className="min-w-0 flex-1">
          <Input
            label="Add a todo"
            placeholder="Add"
            value={text}
            onChange={setText}
            onSubmit={() => void add()}
            className="rounded-none border-0 bg-transparent px-0 shadow-none focus:ring-0 sm:text-[14px]"
          />
        </View>
      </View>
      <Expand open={!!text.trim()}>
        <View className="flex-row flex-wrap items-center gap-1.5 pb-2 pl-[30px]">
          <Day due={due} onChange={setDue} />
          <View className="ml-auto">
            <Button size="sm" onPress={() => void add()}>
              Add
            </Button>
          </View>
        </View>
      </Expand>
    </View>
  )
}

/** Which day it's due. One with a time keeps it. */
function Day({ due, onChange }: { due: string | null; onChange: (due: string | null) => void }) {
  const zone = useZone()
  const now = useNow()
  const it = due ? parseDue(due, zone) : null
  const today = parseDue(new Date(now).toISOString(), zone)!.day
  const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10)
  const set = (day: string) => onChange(day ? (it?.time ? `${day}T${it.time}` : day) : null)
  const other = it && it.day !== today && it.day !== tomorrow ? it.day : ''
  return (
    <>
      {[
        ['Today', today],
        ['Tomorrow', tomorrow],
      ].map(([label, day]) => (
        <Button key={label} size="sm" variant={it?.day === day ? 'primary' : 'outline'} onPress={() => set(day)}>
          {label}
        </Button>
      ))}
      <DatePick label="Another day" value={other} onChange={set} />
      {it ? <Button variant="quiet" size="icon-sm" icon={X} label="No day" onPress={() => onChange(null)} /> : null}
    </>
  )
}
