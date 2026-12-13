// Schedules, watches and todos, changed by hand. A change shows at once; what was there comes back when igor doesn't take it.
import type { QueryClient } from '@tanstack/react-query'
import type { TodoPatch } from '@shared/api'
import type { Schedule, Todo, Watch } from '@shared/types'
import { api, humanError } from './api'
import { host } from './host'
import { keys } from './queries'
import { inTurn } from './saving'

type Due = Pick<Todo, 'due' | 'createdAt'>
/** Todos by when they're due, the ones without a day last, as igor lists them. */
export const byDue = (a: Due, b: Due) => (a.due ?? '9').localeCompare(b.due ?? '9') || a.createdAt.localeCompare(b.createdAt)

export function planActions(qc: QueryClient, agentId: string) {
  /** One of a list: `to` is what's new about it, or all of one that comes back; null: it goes. */
  async function change<T extends { id: string }>(key: readonly unknown[], id: string, to: Partial<T> | null, send: () => Promise<unknown>): Promise<boolean> {
    await qc.cancelQueries({ queryKey: key })
    const was = qc.getQueryData<T[]>(key)?.find((x) => x.id === id) ?? null
    const put = (it: T | null) =>
      qc.setQueryData<T[]>(key, (list) => {
        const at = list?.findIndex((x) => x.id === id) ?? 0
        return list?.toSpliced(at < 0 ? list.length : at, 1, ...(it ? [it] : []))
      })
    put(to && ({ ...was, ...to } as T))
    try {
      await inTurn(key, send, () => void qc.invalidateQueries({ queryKey: key }))
      return true
    } catch (e) {
      put(was)
      host.error(humanError(e))
      return false
    }
  }

  const [schedules, watches, todos] = [keys.schedules(agentId), keys.watches(agentId), keys.todos(agentId)]

  return {
    async removeSchedule(s: Schedule) {
      if (await change(schedules, s.id, null, () => api.deleteSchedule(s.id))) host.undo(`Deleted “${s.title}”`, () => void change(schedules, s.id, s, () => api.setSchedule(s.id, !s.paused)))
    },
    async removeWatch(w: Watch) {
      if (await change(watches, w.id, null, () => api.deleteWatch(w.id))) host.undo(`Deleted “${w.description}”`, () => void change(watches, w.id, w, () => api.restoreWatch(w.id)))
    },
    setSchedule: (s: Schedule, on: boolean) => change<Schedule>(schedules, s.id, { paused: !on }, () => api.setSchedule(s.id, on)),
    async runSchedule(s: Schedule) {
      try {
        await api.runSchedule(s.id)
      } catch (e) {
        host.error(humanError(e))
      }
      await qc.invalidateQueries({ queryKey: keys.tasks(agentId) })
    },

    changeTodo(t: Todo, patch: TodoPatch) {
      const doneAt = patch.done === undefined ? t.doneAt : patch.done ? new Date().toISOString() : null
      return change<Todo>(todos, t.id, { ...patch, doneAt }, () => api.updateTodo(t.id, patch))
    },
    async removeTodo(t: Todo) {
      const again = async () => {
        await api.addTodo(agentId, { id: t.id, text: t.text, due: t.due })
        if (t.done) await api.updateTodo(t.id, { done: true })
      }
      if (await change(todos, t.id, null, () => api.deleteTodo(t.id))) host.undo(`Deleted “${t.text}”`, () => void change(todos, t.id, t, again))
    },
  }
}
