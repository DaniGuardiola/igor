// Schedules, watches and todos, changed by hand. A change shows at once; what was there comes back when igor doesn't take it.
import type { QueryClient } from '@tanstack/react-query'
import type { TodoPatch } from '@shared/api'
import type { Schedule, Todo, Watch } from '@shared/types'
import { api, humanError } from './api'
import { host } from './host'
import { keys } from './queries'

/** Todos by when they're due, the ones without a day last, as igor lists them. */
export const byDue = (a: Todo, b: Todo) => (a.due ?? '9').localeCompare(b.due ?? '9') || a.createdAt.localeCompare(b.createdAt)

export function planActions(qc: QueryClient, agentId: string) {
  async function change<T>(key: readonly unknown[], edit: (list: T[]) => T[], send: () => Promise<unknown>): Promise<boolean> {
    await qc.cancelQueries({ queryKey: key })
    const before = qc.getQueryData<T[]>(key)
    if (before) qc.setQueryData(key, edit(before))
    try {
      await send()
      return true
    } catch (e) {
      qc.setQueryData(key, before)
      host.error(humanError(e))
      return false
    } finally {
      void qc.invalidateQueries({ queryKey: key })
    }
  }
  const without =
    <T extends { id: string }>(gone: T) =>
    (list: T[]) =>
      list.filter((x) => x.id !== gone.id)
  const back =
    <T extends { id: string }>(it: T) =>
    (list: T[]) =>
      list.some((x) => x.id === it.id) ? list : [...list, it]
  const replace = (it: Todo, patch: Partial<Todo>) => (list: Todo[]) => list.map((t) => (t.id === it.id ? { ...t, ...patch } : t))

  const [schedules, watches, todos] = [keys.schedules(agentId), keys.watches(agentId), keys.todos(agentId)]

  return {
    async removeSchedule(s: Schedule) {
      const restore = async () => {
        await api.setSchedule(s.id, true)
        if (s.paused) await api.setSchedule(s.id, false)
      }
      if (await change(schedules, without(s), () => api.deleteSchedule(s.id))) host.undo(`Deleted “${s.title}”`, () => void change(schedules, back(s), restore))
    },
    async removeWatch(w: Watch) {
      if (await change(watches, without(w), () => api.deleteWatch(w.id))) host.undo(`Deleted “${w.description}”`, () => void change(watches, back(w), () => api.restoreWatch(w.id)))
    },
    setSchedule: (s: Schedule, on: boolean) =>
      change<Schedule>(
        schedules,
        (list) => list.map((x) => (x.id === s.id ? { ...x, paused: !on } : x)),
        () => api.setSchedule(s.id, on),
      ),
    async runSchedule(s: Schedule) {
      try {
        await api.runSchedule(s.id)
      } catch (e) {
        host.error(humanError(e))
      }
      await qc.invalidateQueries({ queryKey: keys.tasks(agentId) })
    },

    async addTodo(todo: { text: string; due: string | null }) {
      const t: Todo = { id: `new-${Date.now()}`, agentId, done: false, doneAt: null, createdAt: new Date().toISOString(), ...todo }
      return change(todos, back(t), () => api.addTodo(agentId, todo))
    },
    changeTodo(t: Todo, patch: TodoPatch) {
      const doneAt = patch.done === undefined ? t.doneAt : patch.done ? new Date().toISOString() : null
      return change(todos, replace(t, { ...patch, doneAt }), () => api.updateTodo(t.id, patch))
    },
    async removeTodo(t: Todo) {
      const again = async () => {
        const it = await api.addTodo(agentId, { text: t.text, due: t.due })
        if (t.done) await api.updateTodo(it.id, { done: true })
      }
      if (await change(todos, without(t), () => api.deleteTodo(t.id))) host.undo(`Deleted “${t.text}”`, () => void change(todos, back(t), again))
    },
  }
}
