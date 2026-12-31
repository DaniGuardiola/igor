// The call that is on: over the message box of its chat, and a small sign of it everywhere else.
import { useEffect, useState } from 'react'
import { hangUp, hold, isThrough, loudness, mute, quiet, setHands, setLoud, useCall, useCallIn, type OnCall } from '@client/call'
import { formatDuration } from '@client/format'
import { useAgents } from '@client/queries'
import { Appear, Bars, Button, haptic, HoldButton, Icon, Menu, Press, Text, View, Working } from '@ui'
import { AudioLines, Ear, FileText, Hand, Mic, MicOff, PhoneOff, Square, Volume2 } from '@ui/icons'
import { taskPath } from './task-link'

function said({ state, doing, hands, isMuted }: OnCall) {
  if (state === 'back') return 'Reconnecting…'
  if (state === 'starting') return 'Calling…'
  if (state === 'thinking') return doing ? `${doing}…` : 'Thinking…'
  if (state === 'speaking') return 'Speaking'
  if (isMuted) return 'Muted'
  if (hands === 'held' && state !== 'hearing') return doing ? `${doing}…` : 'Hold the button to talk'
  return 'Listening'
}

/** They can go on talking while it works: what it does is under that. */
const under = ({ state, doing, hands, isMuted }: OnCall) => (doing && (state === 'speaking' || state === 'hearing' || (state === 'listening' && (isMuted || hands === 'free'))) ? `${doing}…` : null)

const STEP_MS = 90
const COUNT = 5

/** How loud they are: a microphone that hears nothing shows. */
function Level({ still }: { still: boolean }) {
  const [levels, setLevels] = useState<number[]>(() => Array(COUNT).fill(0))
  useEffect(() => {
    if (still) return setLevels(Array(COUNT).fill(0))
    const timer = setInterval(() => setLevels((l) => [...l.slice(1), loudness()]), STEP_MS)
    return () => clearInterval(timer)
  }, [still])
  return <Bars levels={levels} />
}

function useLength(since: number | null) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (since === null) return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [since])
  return since === null ? null : formatDuration(Math.max(0, now - since))
}

/** `onOpen`: goes to a page of igor's */
export function CallBar({ threadId, onOpen }: { threadId: string; onOpen: (path: string) => void }) {
  const call = useCallIn(threadId)
  const length = useLength(call?.since ?? null)
  const agent = useAgents().data?.find((a) => a.mainThreadId === threadId)
  if (!call) return null
  const { state, hands, isMuted, isHeld, sound, said: words } = call
  const isAtIt = state === 'thinking' || state === 'speaking'
  const isWaiting = state === 'starting' || state === 'back' || state === 'thinking'
  const press = (fn: () => void) => () => {
    haptic()
    fn()
  }
  const Said = isWaiting ? Working : Text
  return (
    <Appear label="Call" role="group" className="gap-2 border-b border-border px-2 py-2">
      <View className="flex-row items-center gap-1 pl-2">
        <Level still={isMuted || !isThrough(call) || (hands === 'held' && !isHeld)} />
        <View className="min-w-0 flex-1 pl-2">
          <Said className="truncate text-[14px] leading-tight font-medium">{said(call)}</Said>
          {under(call) ? (
            <Working className="truncate text-[12px] leading-tight text-muted-foreground">{under(call)}</Working>
          ) : length ? (
            <Text className="truncate text-[12px] leading-tight text-muted-foreground tabular-nums">{length}</Text>
          ) : null}
        </View>
        {/* a screen reader that says each turn would talk over the call */}
        <View role="status" className="absolute size-px overflow-hidden">
          <Text>{!isThrough(call) || isMuted ? said(call) : ''}</Text>
        </View>
        {isAtIt ? <Button variant="quiet" size="icon" icon={Square} label="Stop" onPress={press(quiet)} /> : null}
        {hands === 'free' ? <Button variant="quiet" size="icon" icon={isMuted ? MicOff : Mic} label={isMuted ? 'Unmute' : 'Mute'} pressed={isMuted} onPress={press(() => mute(!isMuted))} /> : null}
        {sound ? (
          <Button
            variant="quiet"
            size="icon"
            icon={sound === 'ear' ? Ear : Volume2}
            label={sound === 'ear' ? 'Use the speaker' : 'Hold the phone to your ear'}
            onPress={press(() => setLoud(sound === 'ear'))}
          />
        ) : null}
        <Menu
          label="More about this call"
          icon={hands === 'free' ? AudioLines : Hand}
          items={[
            hands === 'free' ? { label: 'Hold a button to talk', icon: Hand, onPress: () => setHands('held') } : { label: 'Just talk', icon: AudioLines, onPress: () => setHands('free') },
            !!words && !!agent && { label: 'Show what was said', icon: FileText, onPress: () => onOpen(taskPath(agent, words)) },
          ]}
        />
        <Button variant="destructive" size="icon" icon={PhoneOff} label="Hang up" onPress={press(hangUp)} />
      </View>
      {hands === 'held' ? (
        <HoldButton held={isHeld} onHold={hold} disabled={!isThrough(call)}>
          {isHeld ? 'Let go when you’re done' : 'Hold to talk'}
        </HoldButton>
      ) : null}
    </Appear>
  )
}

/** Where the call's own chat isn't: that there is one, the way back to it, and its end. `onOpen`: goes to an assistant's chat. */
export function CallElsewhere({ onOpen }: { onOpen: (slug: string) => void }) {
  const call = useCall()
  const agent = useAgents().data?.find((a) => a.mainThreadId === call?.threadId)
  if (!call || call.isShown) return null
  const text = call.state === 'back' ? 'Reconnecting…' : agent ? `On a call with ${agent.name}` : 'On a call'
  return (
    <View label="Call" role="group" className="flex-row items-center gap-1 rounded-full border border-border bg-popover p-1 pl-3 shadow-float">
      <Press label={agent ? `Back to the call with ${agent.name}` : text} onPress={() => agent && onOpen(agent.slug)} className="flex-row items-center gap-2">
        <Icon of={AudioLines} className="size-4 text-brand-text" />
        <Text className="text-[13px] font-medium">{text}</Text>
      </Press>
      <Button variant="quiet" size="icon-sm" icon={PhoneOff} label="Hang up" onPress={hangUp} />
    </View>
  )
}
