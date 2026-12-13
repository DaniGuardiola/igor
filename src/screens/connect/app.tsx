// One plugin being connected: what it is, the step it's at, and at the end as whom and who may use it. A page of its own in the
// first run, a dialog or a screen anywhere else.
import { useEffect, useEffectEvent, useState } from 'react'
import { api, humanError } from '@client/api'
import { useConnectApp } from '@client/connecting'
import { cn } from '@client/format'
import { host } from '@client/host'
import { isBroken, isYours, useCheck, useDisconnect, useGive } from '@client/plugins'
import { useAgents } from '@client/queries'
import type { ConnectorInfo, PluginInfo } from '@shared/types'
import { Avatar, Button, Glide, Icon, Pop, Press, Text, View } from '@ui'
import { Check } from '@ui/icons'
import { Steps } from './flow'
import { Connected, IconTile, Moment, StepTitle } from './parts'

/** Called off: nothing goes on behind the owner's back. */
export const stopConnecting = (what: string) => void (what === 'matrix' ? api.stopMatrixSetup() : api.cancelConnect(what)).catch(() => {})

/** `again`: it's connected already, and what's wanted is another sign-in. */
export function ConnectApp({ app, again = false, onDone }: { app: ConnectorInfo | PluginInfo; again?: boolean; onDone: () => void }) {
  const was = 'state' in app ? app : null
  const [isNew] = useState(!was || !isYours(was) || (was.custom && was.state === 'needs_setup'))
  const [on, setOn] = useState(isNew || again || was?.link?.fix?.kind === 'connect')
  const { c: now, connecting } = useConnectApp(app.id, on)
  const c = (on && now) || was
  const { done } = connecting
  // disconnected: here (also when that says it didn't quite work), or in another window
  const gone = !on && was?.state === 'disabled'
  const left = useEffectEvent(onDone)
  useEffect(() => {
    if (gone) left()
  }, [gone])
  const trouble = c && !done && isBroken(c) ? (c.stateDetail ?? 'Try again in a moment.') : null
  const there = !!c && (done || (!on && isYours(c)))
  return (
    <Steps
      emblem={
        <Glide id={app.id}>
          <IconTile name={app.icon} />
        </Glide>
      }
      connecting={connecting}
      well={there && !trouble}
      connected={
        !there ? null : done && isNew ? (
          <Finish c={c} onDone={onDone} />
        ) : (
          <Connected name={c.name} account={c.link?.account ?? null} extra={c.link?.extra} trouble={trouble} onSeen={done ? onDone : undefined}>
            {done ? null : <There c={c} onAgain={() => setOn(true)} />}
          </Connected>
        )
      }
    />
  )
}

/** What there is to do with one that's connected */
function There({ c, onAgain }: { c: ConnectorInfo; onAgain: () => void }) {
  const { check, checking } = useCheck(c)
  const disconnect = useDisconnect(c.id)
  const open = c.link?.fix?.kind === 'open' ? c.link.fix : null
  return (
    <>
      {open ? (
        <Button size="lg" loading={checking} onPress={() => void check(true)}>
          {open.label}
        </Button>
      ) : null}
      {c.link?.again ? (
        <Button size={open ? 'sm' : 'lg'} variant={open ? 'quiet' : 'outline'} onPress={onAgain}>
          {c.link.again}
        </Button>
      ) : null}
      <Button variant="quiet" size="sm" loading={disconnect.isPending} onPress={() => disconnect.mutate(undefined, { onError: (e) => host.error(humanError(e)) })}>
        Disconnect
      </Button>
    </>
  )
}

/** It's connected. Who may use it: the only assistant gets it, and with several they're asked for. */
export function Finish({ c, onDone }: { c: ConnectorInfo; onDone: () => void }) {
  const { data: agents, isLoading } = useAgents()
  const give = useGive(c.id)
  const [picked, setPicked] = useState<string[]>([])
  // as it was when it was connected: giving it doesn't end the question
  const [mode, setMode] = useState<'one' | 'several' | 'none' | null>(null)
  if (!mode && !isLoading) setMode(!agents?.length || agents.some((a) => a.connectors.includes(c.id)) ? 'none' : agents.length === 1 ? 'one' : 'several')
  const only = mode === 'one' ? agents?.[0]?.id : undefined
  const giveOnly = useEffectEvent((agentId: string) => give(agentId, true))
  useEffect(() => {
    if (only) giveOnly(only)
  }, [only])

  if (!mode) return <Moment />
  if (mode !== 'several') return <Connected name={c.name} account={c.link?.account ?? null} extra={c.link?.extra} onSeen={onDone} />
  const toggle = (id: string) => setPicked(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id])
  return (
    <View>
      <StepTitle>Who can use it?</StepTitle>
      <View role="group" label="Who can use it" className="mt-8 flex-row flex-wrap justify-center gap-x-2 gap-y-4">
        {agents?.map((a, i) => {
          const on = picked.includes(a.id)
          return (
            <Pop key={a.id} order={i}>
              <Press checked={on} onPress={() => toggle(a.id)} className="w-24 items-center gap-2 rounded-2xl py-2">
                <View className={cn('relative rounded-full border-2 p-0.5 transition-colors', on ? 'border-brand' : 'border-transparent')}>
                  <Avatar name={a.name} src={a.avatar} colorOf={a.folder} size={56} />
                  {on ? (
                    <Pop className="absolute -right-0.5 -bottom-0.5">
                      <View className="size-6 items-center justify-center rounded-full border-2 border-background bg-brand">
                        <Icon of={Check} className="size-3 text-brand-foreground" strokeWidth={3.5} />
                      </View>
                    </Pop>
                  ) : null}
                </View>
                <Text className={cn('w-full truncate text-center text-[13.5px]', on ? 'font-medium' : 'text-muted-foreground')}>{a.name}</Text>
              </Press>
            </Pop>
          )
        })}
      </View>
      <View className="mt-8 items-center">
        <Button
          size="lg"
          leads
          onPress={() => {
            for (const agentId of picked) give(agentId, true)
            onDone()
          }}
        >
          Done
        </Button>
      </View>
    </View>
  )
}
