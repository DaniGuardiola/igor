import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CalendarClock, Check, ChevronRight, Eye, Layers, ListTodo, Repeat, Trash2 } from 'lucide-react'
import { useState } from 'react'
import type { Agent, Schedule, Thread, Todo, Watch } from '@shared/types'
import { api, humanError } from '@web/lib/api'
import { keys, useSchedules, useTasks, useTodos, useWatches } from '@web/lib/queries'
import { cn, formatRelative } from '@web/lib/utils'
import { toast } from 'sonner'
import { Button } from '../ui/button'
import { Empty, Skeleton } from '../ui/misc'
import { Dot } from '../ui/pill'
import { Segmented } from '../ui/segmented'
import { Spinner } from '../ui/spinner'

type Tab = 'background' | 'later' | 'todos'

/** Side panel: background work, schedules + watches, todos. */
export function AgentPanel({ agent, initialTab = 'background' }: { agent: Agent; initialTab?: Tab }) {
  const [tab, setTab] = useState<Tab>(initialTab)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-4 pt-3 pb-2">
        <Segmented
          aria-label="Panel"
          value={tab}
          onChange={setTab}
          className="w-full"
          options={[
            { value: 'background', label: 'Background', icon: <Layers /> },
            { value: 'later', label: 'Later', icon: <CalendarClock /> },
            { value: 'todos', label: 'Todos', icon: <ListTodo /> },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6 scrollbar-thin">
        {tab === 'background' ? <Tasks agent={agent} /> : tab === 'later' ? <Later agent={agent} /> : <Todos agent={agent} />}
      </div>
    </div>
  )
}

function ListSkeleton() {
  return (
    <div className="space-y-3 px-3 pt-3">
      {[0, 1, 2].map((i) => (
        <div key={i} className="space-y-1.5">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-1/3" />
        </div>
      ))}
    </div>
  )
}

function Tasks({ agent }: { agent: Agent }) {
  const tasks = useTasks(agent.id)
  if (tasks.isLoading) return <ListSkeleton />
  if (tasks.error) return <Empty title="Couldn't load background work">{humanError(tasks.error)}</Empty>
  if (!tasks.data?.length)
    return (
      <Empty icon={<Layers />} title="Nothing in the background">
        Reminders, watches and helpers {agent.name} starts will show up here.
      </Empty>
    )
  return (
    <ul className="space-y-0.5 pt-1">
      {tasks.data.map((t) => (
        <TaskRow key={t.id} agent={agent} task={t} />
      ))}
    </ul>
  )
}

function TaskRow({ agent, task }: { agent: Agent; task: Thread }) {
  return (
    <li>
      <Link
        to="/a/$slug/t/$threadId"
        params={{ slug: agent.slug, threadId: task.id }}
        className="group flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-accent"
      >
        <span className="flex size-5 shrink-0 items-center justify-center">
          {task.status === 'running' ? (
            <Spinner className="size-3.5 text-brand" />
          ) : (
            <Dot tone={task.status === 'error' ? 'danger' : 'neutral'} className="size-1.5" />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px]">{task.title || 'Background task'}</span>
          <span className="block text-[12.5px] text-muted-foreground">
            {task.status === 'running' ? 'Working now' : task.status === 'error' ? 'Ran into a problem' : 'Done'} ·{' '}
            {formatRelative(task.updatedAt)}
          </span>
        </span>
        <ChevronRight className="size-4 text-subtle-foreground opacity-0 transition-opacity group-hover:opacity-100" />
      </Link>
    </li>
  )
}

function Later({ agent }: { agent: Agent }) {
  const schedules = useSchedules(agent.id)
  const watches = useWatches(agent.id)
  if (schedules.isLoading || watches.isLoading) return <ListSkeleton />
  const activeWatches = watches.data?.filter((w) => w.status === 'active') ?? []
  const s = schedules.data ?? []
  if (s.length === 0 && activeWatches.length === 0)
    return (
      <Empty icon={<CalendarClock />} title="Nothing planned">
        Ask {agent.name} to remind you of something, or to keep an eye out for a mail.
      </Empty>
    )
  return (
    <div className="space-y-4 pt-1">
      {s.length > 0 ? (
        <div>
          <p className="px-3 pb-1 text-[12px] font-medium text-subtle-foreground">Scheduled</p>
          <ul className="space-y-0.5">
            {s.map((x) => (
              <ScheduleRow key={x.id} schedule={x} agentId={agent.id} />
            ))}
          </ul>
        </div>
      ) : null}
      {activeWatches.length > 0 ? (
        <div>
          <p className="px-3 pb-1 text-[12px] font-medium text-subtle-foreground">Watching for</p>
          <ul className="space-y-0.5">
            {activeWatches.map((w) => (
              <WatchRow key={w.id} watch={w} agentId={agent.id} />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

function describeWhen(s: Schedule): string {
  if (s.recurring) return s.nextRunAt ? `Repeats · next ${formatRelative(s.nextRunAt)}` : `Repeats · ${s.when}`
  return s.nextRunAt ? formatRelative(s.nextRunAt) : formatRelative(s.when)
}

function RemoveButton({ label, onRemove }: { label: string; onRemove: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false)
  return (
    <Button
      variant="quiet"
      size="icon-xs"
      aria-label={label}
      loading={busy}
      className="opacity-60 group-hover:opacity-100 focus-visible:opacity-100"
      onClick={async () => {
        setBusy(true)
        try {
          await onRemove()
        } catch (e) {
          toast.error(humanError(e))
        } finally {
          setBusy(false)
        }
      }}
    >
      {busy ? null : <Trash2 />}
    </Button>
  )
}

function ScheduleRow({ schedule, agentId }: { schedule: Schedule; agentId: string }) {
  const qc = useQueryClient()
  return (
    <li className="group flex items-start gap-3 rounded-xl px-3 py-2.5 hover:bg-accent/60">
      <span className="mt-0.5 text-muted-foreground">
        {schedule.recurring ? <Repeat className="size-4" strokeWidth={1.75} /> : <CalendarClock className="size-4" strokeWidth={1.75} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn('block text-[14px] leading-snug', !schedule.enabled && 'text-muted-foreground line-through')}>{schedule.task}</span>
        <span className="block text-[12.5px] text-muted-foreground">{describeWhen(schedule)}</span>
      </span>
      <RemoveButton
        label="Cancel this"
        onRemove={async () => {
          await api.deleteSchedule(schedule.id)
          qc.setQueryData(keys.schedules(agentId), (l: Schedule[] | undefined) => l?.filter((x) => x.id !== schedule.id))
        }}
      />
    </li>
  )
}

function WatchRow({ watch, agentId }: { watch: Watch; agentId: string }) {
  const qc = useQueryClient()
  return (
    <li className="group flex items-start gap-3 rounded-xl px-3 py-2.5 hover:bg-accent/60">
      <Eye className="mt-0.5 size-4 text-muted-foreground" strokeWidth={1.75} />
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] leading-snug">{watch.description}</span>
        <span className="block text-[12.5px] text-muted-foreground">
          In {watch.source}
          {watch.expiresAt ? ` · until ${formatRelative(watch.expiresAt)}` : ''}
        </span>
      </span>
      <RemoveButton
        label="Stop watching"
        onRemove={async () => {
          await api.deleteWatch(watch.id)
          qc.setQueryData(keys.watches(agentId), (l: Watch[] | undefined) => l?.filter((x) => x.id !== watch.id))
        }}
      />
    </li>
  )
}

function Todos({ agent }: { agent: Agent }) {
  const todos = useTodos(agent.id)
  const qc = useQueryClient()
  const [showDone, setShowDone] = useState(false)
  if (todos.isLoading) return <ListSkeleton />
  const list = todos.data ?? []
  const open = list.filter((t) => !t.done)
  const done = list.filter((t) => t.done)
  const toggle = async (t: Todo) => {
    const prev = qc.getQueryData<Todo[]>(keys.todos(agent.id))
    qc.setQueryData(keys.todos(agent.id), (l: Todo[] | undefined) => l?.map((x) => (x.id === t.id ? { ...x, done: !t.done } : x)))
    try {
      const updated = await api.setTodoDone(t.id, !t.done)
      qc.setQueryData(keys.todos(agent.id), (l: Todo[] | undefined) => l?.map((x) => (x.id === t.id ? updated : x)))
    } catch (e) {
      qc.setQueryData(keys.todos(agent.id), prev)
      toast.error(humanError(e))
    }
  }
  if (list.length === 0)
    return (
      <Empty icon={<ListTodo />} title="No todos">
        Things you ask {agent.name} to keep track of land here.
      </Empty>
    )
  return (
    <div className="pt-1">
      {open.length === 0 ? <p className="px-3 py-3 text-[13.5px] text-muted-foreground">All done. Nice.</p> : null}
      <ul className="space-y-0.5">
        {open.map((t) => (
          <TodoRow key={t.id} todo={t} onToggle={() => toggle(t)} />
        ))}
      </ul>
      {done.length > 0 ? (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setShowDone((s) => !s)}
            className="flex items-center gap-1 px-3 py-1 text-[12.5px] font-medium text-subtle-foreground hover:text-foreground"
          >
            <ChevronRight className={cn('size-3.5 transition-transform', showDone && 'rotate-90')} />
            {done.length} done
          </button>
          {showDone ? (
            <ul className="space-y-0.5">
              {done.map((t) => (
                <TodoRow key={t.id} todo={t} onToggle={() => toggle(t)} />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function TodoRow({ todo, onToggle }: { todo: Todo; onToggle: () => void }) {
  const overdue = !todo.done && todo.due && new Date(todo.due).getTime() < Date.now()
  return (
    <li className="flex items-start gap-3 rounded-xl px-3 py-2 hover:bg-accent/60">
      <button
        type="button"
        role="checkbox"
        aria-checked={todo.done}
        aria-label={todo.done ? `Mark "${todo.text}" as not done` : `Mark "${todo.text}" as done`}
        onClick={onToggle}
        className={cn(
          'mt-0.5 flex size-[18px] shrink-0 items-center justify-center rounded-full border-[1.5px] transition-colors',
          todo.done ? 'border-success bg-success text-white' : 'border-border-strong hover:border-foreground/50',
        )}
      >
        {todo.done ? <Check className="size-3" strokeWidth={3} /> : null}
      </button>
      <span className="min-w-0 flex-1">
        <span className={cn('block text-[14px] leading-snug', todo.done && 'text-muted-foreground line-through')}>{todo.text}</span>
        {todo.due ? (
          <span className={cn('block text-[12.5px] text-muted-foreground', overdue && 'text-destructive')}>
            {overdue ? 'Was due ' : 'Due '}
            {formatRelative(todo.due)}
          </span>
        ) : null}
      </span>
    </li>
  )
}
