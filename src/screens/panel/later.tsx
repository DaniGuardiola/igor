import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Agent, Schedule, Watch } from '@shared/types'
import { cn, formatAgo, formatRelative } from '@client/format'
import { planActions } from '@client/plans'
import { useConnectors, useSchedules, useTasks, useWatches } from '@client/queries'
import { isGoing } from '@client/tasks'
import { useNow } from '@client/use-now'
import { Button, Empty, Icon, Press, Swipe, SwitchRow, Text, View, type IconType } from '@ui'
import { CalendarClock, Play, Repeat, Trash2 } from '@ui/icons'
import { ConnectorIcon } from '../icons'
import { Group, Loaded, ROW, TaskRow, useAsks } from './parts'

const ICON = 'size-[18px] shrink-0 text-muted-foreground'
const line = (...parts: (string | null | false | undefined)[]) => parts.filter(Boolean).join(' · ')

const whenOf = (s: Schedule, now: number) => {
  if (!s.recurring) return capital(formatRelative(s.nextRunAt ?? s.when, now))
  return line(s.rhythm, s.paused ? 'Paused' : s.nextRunAt && `next ${formatRelative(s.nextRunAt, now)}`)
}
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Where a watch looks: the connector's name and logo. */
function useSource() {
  const connectors = useConnectors().data
  return (w: Watch) => {
    const c = connectors?.find((x) => x.id === w.source)
    return { name: c?.name ?? capital(w.source), logo: c?.icon ?? w.source }
  }
}
const untilOf = (w: Watch, now: number) => {
  if (w.repeat) return line('Every time', w.lastFiredAt && `last ${formatAgo(w.lastFiredAt, now)}`)
  return w.expiresAt ? `until ${formatRelative(w.expiresAt, now)}` : null
}

/** What's planned: schedules, and what is watched for. */
export function Later({ agent, onOpen }: { agent: Agent; onOpen: (id: string) => void }) {
  const schedules = useSchedules(agent.id)
  const watches = useWatches(agent.id)
  const sourceOf = useSource()
  const plans = planActions(useQueryClient(), agent.id)
  const now = useNow()
  return (
    <Loaded what="what’s planned" from={[schedules, watches]}>
      {() => {
        const [s, w] = [schedules.data!, watches.data!]
        if (!s.length && !w.length) return <Empty title="Nothing planned" />
        const both = s.length > 0 && w.length > 0
        return (
          <View className="gap-4">
            {s.length ? (
              <Group title={both && 'Scheduled'}>
                {s.map((x) => (
                  <Swipe key={x.id} onAway={() => void plans.removeSchedule(x)}>
                    <PlanRow icon={<Icon of={x.recurring ? Repeat : CalendarClock} className={ICON} />} title={x.title} detail={whenOf(x, now)} dim={x.paused} onPress={() => onOpen(x.id)} />
                  </Swipe>
                ))}
              </Group>
            ) : null}
            {w.length ? (
              <Group title={both && 'Watching for'}>
                {w.map((x) => {
                  const { name, logo } = sourceOf(x)
                  return (
                    <Swipe key={x.id} onAway={() => void plans.removeWatch(x)}>
                      <PlanRow icon={<ConnectorIcon name={logo} className={ICON} />} title={x.description} detail={line(name, untilOf(x, now))} onPress={() => onOpen(x.id)} />
                    </Swipe>
                  )
                })}
              </Group>
            ) : null}
          </View>
        )
      }}
    </Loaded>
  )
}

const PlanRow = ({ icon, title, detail, dim, onPress }: { icon: React.ReactNode; title: string; detail: string; dim?: boolean; onPress: () => void }) => (
  <View role="listitem">
    <Press onPress={onPress} className={cn(ROW, 'w-full bg-background', dim && 'opacity-60')}>
      {icon}
      <View className="min-w-0 flex-1">
        <Text className="truncate text-[14px] leading-snug">{title}</Text>
        <Text className="truncate text-[12.5px] text-muted-foreground">{detail}</Text>
      </View>
    </Press>
  </View>
)

/** A schedule or a watch by its id, while it's planned. */
export function usePlan(agentId: string, id: string | undefined) {
  const schedule = useSchedules(agentId).data?.find((s) => s.id === id)
  const watch = useWatches(agentId).data?.find((w) => w.id === id)
  return schedule ? { title: schedule.title, schedule } : watch ? { title: watch.description, watch } : null
}
type Plan = NonNullable<ReturnType<typeof usePlan>>

/** One of them: all of what it says, how it went so far, and what can be done with it. */
export function PlanView({ agent, plan, onGone }: { agent: Agent; plan: Plan; onGone: () => void }) {
  const { schedule, watch } = plan
  const plans = planActions(useQueryClient(), agent.id)
  const sourceOf = useSource()
  const runs = useTasks(agent.id, (schedule ?? watch)?.id)
  const asks = useAsks(agent.id)
  const now = useNow()
  const [starting, setStarting] = useState(false)
  const going = runs.data?.some(isGoing)

  const remove = () => {
    onGone()
    void (schedule ? plans.removeSchedule(schedule) : watch && plans.removeWatch(watch))
  }
  const run = async () => {
    setStarting(true)
    await plans.runSchedule(schedule!)
    setStarting(false)
  }

  return (
    <View className="gap-5 px-3 pt-1">
      <View className="gap-4">
        {schedule ? (
          <Fact icon={schedule.recurring ? Repeat : CalendarClock}>{whenOf({ ...schedule, paused: false }, now)}</Fact>
        ) : watch ? (
          <View className="flex-row items-center gap-2">
            <ConnectorIcon name={sourceOf(watch).logo} className="size-4 shrink-0 text-muted-foreground" />
            <Text className="shrink text-[13.5px] text-muted-foreground">{line(sourceOf(watch).name, untilOf(watch, now))}</Text>
          </View>
        ) : null}
        <Text className="text-[14.5px] leading-relaxed break-words whitespace-pre-wrap">{(schedule ?? watch)!.task}</Text>
        {watch?.onTimeout ? <Text className="text-[13.5px] leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">{`If nothing comes: ${watch.onTimeout}`}</Text> : null}
      </View>

      {schedule?.recurring ? (
        <View className="overflow-hidden rounded-2xl border border-border bg-card">
          <SwitchRow title={schedule.paused ? 'Paused' : 'On'} checked={!schedule.paused} onChange={(on) => void plans.setSchedule(schedule, on)} />
        </View>
      ) : null}
      <View className={cn('flex-row gap-2', !schedule && '-ml-3')}>
        {schedule ? (
          <Button variant="outline" size="sm" icon={Play} onPress={run} loading={starting} disabled={going}>
            {going ? 'Running' : 'Run now'}
          </Button>
        ) : null}
        <Button variant="destructive-ghost" size="sm" icon={Trash2} onPress={remove}>
          Delete
        </Button>
      </View>

      {runs.data?.length ? (
        <View className="-mx-3">
          <Group title="Runs">
            {runs.data.map((t) => (
              <TaskRow key={t.id} agent={agent} task={t} asks={asks} now={now} />
            ))}
          </Group>
        </View>
      ) : null}
    </View>
  )
}

const Fact = ({ icon, children }: { icon: IconType; children: string }) => (
  <View className="flex-row items-center gap-2">
    <Icon of={icon} className="size-4 shrink-0 text-muted-foreground" />
    <Text className="shrink text-[13.5px] text-muted-foreground">{children}</Text>
  </View>
)
