// Todos that aren't at igor yet. This device keeps each until it is, or is thrown away, so a bad line loses none.
import { useSyncExternalStore } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import type { Todo } from '@shared/types'
import { api, humanError, newId } from './api'
import { host } from './host'
import { keys } from './queries'

export interface UnsentTodo extends Pick<Todo, 'id' | 'text' | 'due' | 'createdAt'> {
  /** why it isn't there; null: it's on its way */
  error: string | null
}

const lists = new Map<string, UnsentTodo[]>()
const watchers = new Set<() => void>()

const storeKey = (agentId: string) => `igor.todos.${agentId}`

function read(agentId: string): UnsentTodo[] {
  try {
    return (JSON.parse(host.store.get(storeKey(agentId)) ?? '[]') as UnsentTodo[]).map((t) => ({ ...t, error: t.error ?? 'Not added' }))
  } catch {
    return []
  }
}
export function unsentTodos(agentId: string): UnsentTodo[] {
  if (!lists.has(agentId)) lists.set(agentId, read(agentId))
  return lists.get(agentId)!
}
function set(agentId: string, list: UnsentTodo[]) {
  lists.set(agentId, list)
  host.store.set(storeKey(agentId), list.length ? JSON.stringify(list) : null)
  for (const fn of watchers) fn()
}
const watch = (fn: () => void) => {
  watchers.add(fn)
  return () => void watchers.delete(fn)
}

export const useUnsentTodos = (agentId: string) => useSyncExternalStore(watch, () => unsentTodos(agentId))

export function newTodos(qc: QueryClient, agentId: string) {
  const without = (id: string) => unsentTodos(agentId).filter((t) => t.id !== id)
  /** The same one again: igor has it once, also when only its answer was lost. */
  async function send(t: UnsentTodo) {
    set(agentId, [...without(t.id), { ...t, error: null }])
    try {
      const todo = await api.addTodo(agentId, { id: t.id, text: t.text, due: t.due })
      const key = keys.todos(agentId)
      await qc.cancelQueries({ queryKey: key })
      qc.setQueryData<Todo[]>(key, (list) => list && [...list.filter((x) => x.id !== todo.id), todo])
      set(agentId, without(t.id))
      void qc.invalidateQueries({ queryKey: key })
    } catch (e) {
      set(agentId, [...without(t.id), { ...t, error: humanError(e) }])
    }
  }
  return {
    add: (todo: { text: string; due: string | null }) => void send({ id: newId(), ...todo, createdAt: new Date().toISOString(), error: null }),
    retry: (t: UnsentTodo) => void send(t),
    discard: (id: string) => set(agentId, without(id)),
  }
}
