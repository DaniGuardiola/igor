// A chat's messages. It opens at its end and stays there while it grows, until the person scrolls up. What they send goes to the
// top, and the answer fills the space under it.
import { KeyboardAwareLegendList } from '@legendapp/list/keyboard'
import type { LegendListRef } from '@legendapp/list/react-native'
import { memo, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import { useWindowDimensions, View } from 'react-native'
import { KeyboardController, KeyboardEvents, KeyboardStickyView, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller'
import Reanimated, { FadeIn, FadeOut, useDerivedValue, useReducedMotion, useSharedValue } from 'react-native-reanimated'
import { withUniwind } from 'uniwind'
import type { PendingMessage } from '@client/chat'
import { useConnection } from '@client/connection'
import { host } from '@client/host'
import { nearest, type TimelineItem } from '@client/timeline'
import { useTimeline, type ThreadController } from '@client/use-thread'
import { ChatItem } from '@screens/chat/item'
import type { Agent } from '@shared/types'
import { Button, Spinner } from '@ui'
import { ArrowDown } from '@ui/icons'
import { Selectable } from '@ui/markdown'
import { Found, PhoneFrame } from './message-frame'

/** under the last message */
const END = 16
/** a message may fill this much of the room; of a longer one only its end stays in view over the answer */
const SHOWN = 0.6
/** how far down "Reconnecting…" comes (../reconnecting.tsx): a message alone up there stands under it */
const PILL = 28
/** what was looked for stands this far from the top */
const LOOKED_AT = 120
/** these are always drawn: the way back to the end is short */
const LAST = { bottom: 3 }
/** this near to the end, it stays there */
const NEAR = 0.1

interface ThreadListProps {
  thread: ThreadController
  agent: Agent
  /** the composer's height: the messages end above it */
  dock: number
  /** how much of that goes when the keyboard comes */
  keyboardOffset: number
  /** under the last message */
  end?: ReactElement | null
  /** back to where it was written */
  onEdit: (message: PendingMessage) => void
}

export function ThreadList({ thread, agent, dock, keyboardOffset, end, onEdit }: ThreadListProps) {
  const { state, pending, found, latest, markRead, loadOlder, loadNewer } = thread
  const items = useTimeline(thread, agent.id)
  const list = useRef<LegendListRef>(null)
  const calm = useReducedMotion()
  // a keyboard that was there before the list is one it doesn't know of, until something about it changes
  const [unknown, setUnknown] = useState(() => Math.max(0, KeyboardController.state().height - keyboardOffset))
  useEffect(() => {
    if (!unknown) return
    const changes = (['keyboardWillShow', 'keyboardWillHide'] as const).map((what) => KeyboardEvents.addListener(what, () => setUnknown(0)))
    return () => changes.forEach((change) => change.remove())
  }, [unknown])
  const covered = useSharedValue(dock + unknown)
  useLayoutEffect(() => covered.set(dock + unknown), [covered, dock, unknown])
  // the keyboard first takes the space that's still empty under an answer, so what's said stays where it is
  const { height: keyboard, progress } = useReanimatedKeyboardAnimation()
  const empty = useSharedValue(0)
  const keyboardBefore = useSharedValue(0)
  const inset = useDerivedValue(() => {
    const up = -keyboard.get() - keyboardOffset * progress.get()
    return covered.get() - Math.min(empty.get(), Math.max(0, up - keyboardBefore.get()))
  })
  const turns = useMemo(() => inTurns(items), [items])
  /** it may be one that isn't shown */
  const target = found && nearest(items, state.messages, found.id)
  const lit = useMemo(() => (found && target ? { id: target } : null), [found, target])
  const indexOf = (id: string) => turns.findIndex((t) => t.items.some((i) => is(i, id)))

  // ---- at the end, or not ----
  const [isAtEnd, setAtEnd] = useState(!found)
  const [isLoaded, setLoaded] = useState(false)
  useEffect(() => {
    if (!isLoaded) return
    const look = () => {
      const now = list.current?.getState()
      if (now) setAtEnd(now.isFollowingEnd || now.isAtEnd)
    }
    look()
    const stops = (['isFollowingEnd', 'isAtEnd'] as const).map((what) => list.current?.getState().listen(what, look))
    return () => stops.forEach((stop) => stop?.())
  }, [isLoaded])
  const isFollowing = isAtEnd && !state.hasNewer
  const last = `${items.at(-1)?.key} ${state.live?.parts.length}`
  const [seen, setSeen] = useState(last)
  if (isFollowing && seen !== last) setSeen(last)

  const inFront = useSyncExternalStore(host.onAwake, host.awake)
  useEffect(() => {
    if (isFollowing && inFront) markRead()
  }, [isFollowing, inFront, markRead, state.messages])

  // coming back to the app with the keyboard open, the list hears of it too late
  const keepEnd = useEffectEvent(() => void (isFollowing && !isRising && !isSeeking && list.current?.scrollToEnd({ animated: false })))
  useEffect(() => {
    const opened = KeyboardEvents.addListener('keyboardDidShow', () => keepEnd())
    return () => opened.remove()
  }, [])
  // now and then it misses that the composer is a line higher, or how tall an answer became while the app was closed
  const [tall, setTall] = useState(0)
  useEffect(() => {
    const soon = setTimeout(() => keepEnd(), 200)
    return () => clearTimeout(soon)
  }, [dock, tall])

  const toEnd = async () => {
    await latest()
    const now = list.current?.getState()
    // from far off there's nothing to see on the way
    if (now) void list.current?.scrollToEnd({ animated: !calm && now.contentLength - now.scroll < 4 * now.scrollLength })
  }

  // ---- what they just sent rises to the top ----
  const sent = pending.findLast((p) => p.status === 'sending')?.id
  const [top, setTop] = useState<{ id: string; height: number; width: number }>()
  // of a phone held the other way the room is another
  const { width } = useWindowDimensions()
  const [rising, setRising] = useState<string>()
  const isRising = !!rising || (!!sent && sent !== top?.id)
  useLayoutEffect(() => {
    if (sent && sent !== top?.id) setRising(sent)
  }, [sent, top])
  useEffect(() => {
    if (!rising || !isLoaded) return
    // by then the composer is as high as one line again
    const soon = setTimeout(() => {
      const up = Math.max(0, KeyboardController.state().height - keyboardOffset)
      keyboardBefore.set(up)
      setTop({ id: rising, height: list.current!.getState().scrollLength - dock - up - END, width })
    }, 50)
    return () => clearTimeout(soon)
  }, [rising, isLoaded, dock, keyboardOffset, keyboardBefore, width])
  useLayoutEffect(() => {
    if (top?.width !== width) empty.set(0)
  }, [top, width, empty])
  const rise = () => void list.current?.scrollToEnd({ animated: !calm }).then(() => setRising(undefined))

  // ---- what was looked for ----
  // Where it is comes out on the way there, as what's around it is measured: it goes there until that stays the same.
  // Nobody needs to see it when the chat opens there.
  const [reached, setReached] = useState<typeof found>(null)
  const isSeeking = !!found && found !== reached
  const [isOpen, setOpen] = useState(false)
  if (isLoaded && !isSeeking && !isOpen) setOpen(true)
  const inTurn = useRef<{ in: typeof found; y: number }>(null)
  const yOf = () => (inTurn.current?.in === found ? inTurn.current.y : null)
  // the last one would go to its end without a `viewPosition`
  const seekTo = (index: number, y: number, animated: boolean) => list.current!.scrollToIndex({ index, animated, viewPosition: 0, viewOffset: LOOKED_AT - y })
  /** to one that's drawn already, the way is shown */
  const glide = useEffectEvent(async () => {
    const index = indexOf(target!)
    const { startBuffered, endBuffered } = list.current!.getState()
    const y = yOf()
    if (isOpen && !calm && y !== null && index >= startBuffered && index <= endBuffered) await seekTo(index, y, true)
  })
  const seek = useEffectEvent((stops: number[]) => {
    const index = indexOf(target!)
    const y = yOf()
    if (y !== null) stops.push(list.current!.getState().scroll)
    const last = stops.slice(-3)
    if (index < 0 || (last.length === 3 && Math.max(...last) - Math.min(...last) < 1)) setReached(found)
    else void seekTo(index, y ?? 0, false)
  })
  useEffect(() => {
    if (!isLoaded || !isSeeking) return
    const stops: number[] = []
    const timers = [
      setTimeout(async () => {
        await glide()
        if (timers.length)
          timers.push(
            setInterval(() => seek(stops), 30),
            setTimeout(() => setReached(found), 1_000),
          )
      }, 30),
    ]
    return () => timers.splice(0).forEach(clearTimeout)
  }, [isLoaded, isSeeking, found])

  return (
    <Selectable value={false}>
      <Found value={lit}>
        <KeyboardAwareLegendList
          ref={list}
          style={{ flex: 1, opacity: Number(isOpen) }}
          data={turns}
          keyExtractor={(t) => t.key}
          renderItem={({ item }: { item: Turn }) => (
            <TurnRow
              turn={item}
              thread={thread}
              agent={agent}
              onEdit={onEdit}
              height={item.key === top?.id && top.width === width ? top.height : 0}
              onReady={rise}
              onEmpty={(height) => empty.set(height)}
              found={target && item.items.some((i) => is(i, target)) ? found : null}
              target={target}
              onFound={(y) => (inTurn.current = { in: found, y })}
            />
          )}
          extraData={[thread, agent, top, width, found]}
          estimatedItemSize={300}
          drawDistance={600}
          alwaysRender={LAST}
          alignItemsAtEnd
          recycleItems={false}
          initialScrollAtEnd
          maintainScrollAtEnd={!state.hasNewer && !isRising && !isSeeking}
          maintainScrollAtEndThreshold={NEAR}
          maintainVisibleContentPosition
          contentInsetEndAdjustment={inset}
          keyboardOffset={keyboardOffset}
          onLoad={() => setLoaded(true)}
          onContentSizeChange={(_, height) => setTall(height)}
          onStartReached={() => void loadOlder()}
          onStartReachedThreshold={2}
          onEndReached={() => void loadNewer()}
          onEndReachedThreshold={1}
          ListHeaderComponent={<More loading={thread.loadingOlder} />}
          ListFooterComponent={
            <View style={{ paddingBottom: END }}>
              {end}
              {state.hasNewer ? <More loading={thread.loadingNewer} /> : null}
            </View>
          }
          keyboardShouldPersistTaps="handled"
          scrollsChildToFocus={false}
        />
      </Found>
      {isFollowing || isRising || isSeeking ? null : <Jump isNew={seen !== last} onPress={() => void toEnd()} dock={dock} keyboardOffset={keyboardOffset} />}
    </Selectable>
  )
}

/** What somebody says and what it leads to: one row, so the space an answer grows into is part of it and nothing around it moves. */
interface Turn {
  key: string
  items: TimelineItem[]
}

const is = (item: TimelineItem, id: string) => item.key === id || ('message' in item && item.message?.id === id)

function inTurns(items: TimelineItem[]): Turn[] {
  const turns: Turn[] = []
  items.forEach((item, i) => {
    const isSaid = item.kind === 'user' || item.kind === 'pending'
    const turn = turns.at(-1)
    if (!turn || item.kind === 'day' || (isSaid && items[i - 1]!.kind !== 'day')) turns.push({ key: item.key, items: [item] })
    else {
      turn.items.push(item)
      if (isSaid) turn.key = item.key
    }
  })
  return turns
}

interface TurnRowProps extends Pick<ThreadListProps, 'thread' | 'agent' | 'onEdit'> {
  turn: Turn
  /** at least */
  height: number
  onReady: () => void
  /** how much of it there's nothing in */
  onEmpty: (height: number) => void
  /** it's in this turn */
  found: object | null
  target: string | null
  onFound: (y: number) => void
}

const TurnRow = memo(
  function TurnRow({ turn, thread, agent, onEdit, height, onReady, onEmpty, found, target, onFound }: TurnRowProps) {
    const [said, setSaid] = useState(0)
    const over = Math.max(0, said - height * SHOWN)
    const isUnderPill = useConnection() !== 'here' && !!height && turn.items.length === 1
    const isReady = useRef(false)
    const ys = useRef(new Map<string, number>())
    const shown = useRef<typeof found>(null)
    const look = () => {
      if (!found || found === shown.current) return
      const y = ys.current.get(turn.items.find((i) => is(i, target!))!.key)
      if (y === undefined) return
      shown.current = found
      onFound(y)
    }
    useEffect(look)
    return (
      <View
        className="w-full max-w-[640px] self-center px-4"
        style={{ minHeight: height && height + over, paddingTop: isUnderPill ? PILL : 0 }}
        onLayout={({ nativeEvent: { layout } }) => {
          if (!height || isReady.current || layout.height < height - 1) return
          isReady.current = true
          onReady()
        }}
      >
        <View onLayout={(e) => height && onEmpty(Math.max(0, height + over - e.nativeEvent.layout.height))}>
          {turn.items.map((item, i) => (
            <View
              key={item.key}
              onLayout={({ nativeEvent: { layout } }) => {
                if (!i) setSaid(layout.height)
                ys.current.set(item.key, layout.y)
                look()
              }}
            >
              <ChatItem item={item} thread={thread} agent={agent} Frame={PhoneFrame} onEdit={onEdit} />
            </View>
          ))}
        </View>
      </View>
    )
  },
  (a, b) =>
    a.height === b.height &&
    a.found === b.found &&
    a.agent === b.agent &&
    a.thread.id === b.thread.id &&
    a.turn.items.length === b.turn.items.length &&
    a.turn.items.every((item, i) => item === b.turn.items[i]),
)

const More = ({ loading }: { loading: boolean }) => <View className="h-10 items-center justify-center">{loading ? <Spinner /> : null}</View>

const Moving = withUniwind(Reanimated.View)

/** the way to the end, over the composer */
function Jump({ isNew, onPress, dock, keyboardOffset }: { isNew: boolean; onPress: () => void; dock: number; keyboardOffset: number }) {
  // while the keyboard goes, the list is off its end for a moment
  const [isSure, setSure] = useState(false)
  useEffect(() => {
    const soon = setTimeout(() => setSure(true), 400)
    return () => clearTimeout(soon)
  }, [])
  if (!isSure) return null
  return (
    <KeyboardStickyView offset={{ opened: keyboardOffset }} pointerEvents="box-none" style={{ position: 'absolute', bottom: 0, alignSelf: 'center' }}>
      <Moving entering={FadeIn.duration(150)} exiting={FadeOut.duration(150)} style={{ paddingBottom: dock + 8 }} pointerEvents="box-none">
        <View className="rounded-full bg-card shadow-float">
          <Button variant="outline" size="icon" icon={ArrowDown} label={isNew ? 'Jump to latest, there’s something new' : 'Jump to latest'} onPress={onPress} />
          {isNew ? <View pointerEvents="none" className="absolute -top-0.5 -right-0.5 size-3 rounded-full border-2 border-background bg-brand" /> : null}
        </View>
      </Moving>
    </KeyboardStickyView>
  )
}
