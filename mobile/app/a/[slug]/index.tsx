import { router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { KeyboardAvoidingView, KeyboardStickyView } from 'react-native-keyboard-controller'
import Animated, { FadeIn } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { api } from '@client/api'
import { call, useCall } from '@client/call'
import { cn } from '@client/format'
import { useConnection } from '@client/connection'
import { host } from '@client/host'
import { useShowsWork, useTasks, useVoice } from '@client/queries'
import { groupTasks } from '@client/tasks'
import { doing, isAtWork, isHello } from '@client/timeline'
import { useThread } from '@client/use-thread'
import { isPicture } from '@screens/chat/file-part'
import { useAsks } from '@screens/panel/parts'
import { threadActivity } from '@shared/thread-reducer'
import type { Agent, ReplyPart } from '@shared/types'
import { Avatar, back, Button, go, LoadError, Spinner, Text } from '@ui'
import { ArrowLeft, Layers, Settings2 } from '@ui/icons'
import { Composer, type ComposerHandle } from '../../../src/chat/composer'
import { EmptyChat, Suggestions } from '../../../src/chat/empty-chat'
import { ReplyTo } from '../../../src/chat/message-frame'
import { ThreadList } from '../../../src/chat/thread-list'
import { Gallery } from '../../../src/chat/viewer'
import { LAST_CHAT } from '../../../src/host'
import { askToNotify, lookAt } from '../../../src/notifications'
import { Reconnecting } from '../../../src/reconnecting'
import { useRouteAgent } from '../../../src/route-agent'
import { setFloor } from '../../../src/toast'

export default function ChatPage() {
  const { agent, trouble } = useRouteAgent()
  const insets = useSafeAreaInsets()
  const isHere = useConnection() === 'here'
  useFocusEffect(
    useCallback(() => {
      if (!agent) return
      host.store.set(LAST_CHAT, agent.slug)
      // while igor can't be reached, what it says isn't seen here
      if (isHere) return lookAt(agent.mainThreadId)
    }, [agent, isHere]),
  )
  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }}>
      {agent ? (
        <Chat key={agent.mainThreadId} agent={agent} />
      ) : (
        <>
          <View className="h-14 justify-center pl-2">
            <Button variant="quiet" size="icon" icon={ArrowLeft} label="Back" onPress={back} />
          </View>
          {trouble}
        </>
      )}
    </View>
  )
}

function Chat({ agent }: { agent: Agent }) {
  const { m, panel, open, answer } = useLocalSearchParams<{ m?: string; panel?: string; open?: string; answer?: string }>()
  const thread = useThread(agent.mainThreadId, { agentId: agent.id, isMain: true })
  const { state, goTo } = thread
  const home = `/a/${encodeURIComponent(agent.slug)}`
  // a message to go to, once
  useEffect(() => {
    if (!m) return
    goTo(m)
    router.setParams({ m: undefined })
  }, [m, goTo])
  // the assistant called, and they picked up (modules/phone, RingActivity.kt)
  useEffect(() => {
    if (!answer) return
    router.setParams({ answer: undefined })
    void call(agent.mainThreadId, answer)
  }, [answer, agent.mainThreadId])
  useEffect(() => {
    if (!panel) return
    router.setParams({ panel: undefined, open: undefined })
    go(open ? `${home}/plan/${encodeURIComponent(open)}` : `${home}/panel?tab=${panel}`)
  }, [panel, open, home])

  const insets = useSafeAreaInsets()
  const composer = useRef<ComposerHandle>(null)
  const [dock, setDock] = useState(DOCK + insets.bottom)
  const send = (...message: Parameters<typeof thread.send>) => {
    thread.send(...message)
    askToNotify()
  }
  useFocusEffect(
    useCallback(() => {
      setFloor(dock)
      return () => setFloor(0)
    }, [dock]),
  )
  const ask = { agent, onSend: send, onType: (text: string) => composer.current?.setText(text) }
  const { showsWork } = useShowsWork()
  const running = isAtWork(state, showsWork)
  const isCallable = useVoice().data?.state === 'ready'
  const isInCall = useCall()?.threadId === agent.mainThreadId
  const isEmpty = state.loaded && !state.messages.length && !state.running && !thread.pending.length
  // nobody has answered their hello yet
  const helloOnly = state.messages.length > 0 && !state.hasMore && !state.running && !thread.pending.length && state.messages.every((x) => x.role === 'assistant')
  const [replyTo] = useState(() => (to: ReplyPart) => composer.current?.reply(to))

  const messages = useRef(state.messages)
  useEffect(() => void (messages.current = state.messages), [state.messages])
  const [pictures] = useState(() => () => messages.current.flatMap((m) => m.parts.flatMap((p) => (p.type === 'file' && isPicture(p.mime) ? [{ src: api.fileUrl(p.fileId), name: p.name }] : []))))

  return (
    <Gallery value={pictures}>
      <ReplyTo value={replyTo}>
        <Header agent={agent} state={state} />
        <View className="flex-1">
          {isEmpty ? (
            <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={-insets.bottom} style={{ flex: 1 }}>
              <ScrollView contentContainerStyle={{ flexGrow: 1, paddingBottom: DOCK + insets.bottom }} keyboardShouldPersistTaps="handled">
                <EmptyChat {...ask} />
              </ScrollView>
            </KeyboardAvoidingView>
          ) : state.loaded ? (
            <ThreadList
              thread={thread}
              agent={agent}
              dock={dock}
              keyboardOffset={insets.bottom}
              onEdit={(message) => composer.current?.takeBack(message)}
              end={
                helloOnly ? (
                  <View className="items-start px-4 pt-6">
                    <Suggestions {...ask} />
                  </View>
                ) : null
              }
            />
          ) : thread.loadError ? (
            <LoadError text={thread.loadError} onRetry={thread.reload} />
          ) : (
            // only a chat this phone never had, on a slow connection
            <Animated.View entering={FadeIn.delay(500)} className="flex-1 items-center justify-center" style={{ paddingBottom: DOCK + insets.bottom }}>
              <Spinner />
            </Animated.View>
          )}
          {/* what's said goes under the header and the composer without an edge */}
          <View pointerEvents="none" className="absolute inset-x-0 top-0 h-4 bg-linear-to-b from-background to-background/0" />
          <KeyboardStickyView offset={{ opened: insets.bottom }} style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
            <View pointerEvents="none" className="absolute inset-x-0 -top-4 h-4 bg-linear-to-t from-background to-background/0" />
            <View onLayout={(e) => setDock(e.nativeEvent.layout.height)} style={{ paddingBottom: insets.bottom + 8 }} className="bg-background px-3 pt-1">
              <View className="w-full max-w-[640px] self-center">
                <Composer
                  ref={composer}
                  threadId={agent.mainThreadId}
                  agentName={agent.name}
                  running={running}
                  placeholder={running ? 'Add something…' : `Message ${agent.name}`}
                  onSend={send}
                  onStop={() => void thread.interrupt()}
                  onCall={isCallable && !isInCall ? () => void call(agent.mainThreadId) : undefined}
                />
              </View>
            </View>
          </KeyboardStickyView>
          <Reconnecting />
        </View>
      </ReplyTo>
    </Gallery>
  )
}

/** the composer with one line in it */
const DOCK = 66

function Header({ agent, state }: { agent: Agent; state: Parameters<typeof isHello>[0] }) {
  const { needs, working } = groupTasks(useTasks(agent.id).data ?? [], useAsks(agent.id))
  const { showsWork } = useShowsWork()
  const activity = isHello(state) ? 'idle' : threadActivity(state, showsWork)
  const status =
    activity === 'approval'
      ? { text: 'Needs your OK', look: 'text-warning-foreground' }
      : activity === 'hands'
        ? { text: 'Needs your hands', look: 'text-warning-foreground' }
        : activity === 'working'
          ? { text: doing(state, showsWork), look: 'text-brand-text' }
          : { text: agent.description, look: 'text-muted-foreground' }
  return (
    <View className="min-h-14 flex-row items-center gap-1 px-2 py-1">
      <Button variant="quiet" size="icon" icon={ArrowLeft} label="Back" onPress={back} />
      <View className="min-w-0 flex-1 flex-row items-center gap-3">
        <Avatar name={agent.name} src={agent.avatar} colorOf={agent.folder} size={34} status={activity === 'idle' ? null : activity} />
        <View className="min-w-0 flex-1">
          <Text heading className="truncate text-[16px] leading-tight font-semibold tracking-tight">
            {agent.name}
          </Text>
          {status.text ? <Text className={cn('truncate text-[12.5px] leading-tight', status.look)}>{status.text}</Text> : null}
        </View>
      </View>
      <View>
        <Button
          variant="quiet"
          size="icon"
          icon={Layers}
          label={`Background, later and todos${needs.length ? ' (needs you)' : working.length ? ' (working)' : ''}`}
          onPress={() => go(`/a/${encodeURIComponent(agent.slug)}/panel`)}
        />
        {needs.length || working.length ? (
          <View pointerEvents="none" className={cn('absolute top-1.5 right-1.5 size-2.5 rounded-full border-2 border-background', needs.length ? 'bg-warning' : 'bg-brand')} />
        ) : null}
      </View>
      <Button variant="quiet" size="icon" icon={Settings2} label={`${agent.name}’s settings`} onPress={() => go(`/a/${encodeURIComponent(agent.slug)}/settings`)} />
    </View>
  )
}
