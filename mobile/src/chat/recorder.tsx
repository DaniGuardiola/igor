// A voice note while it's spoken: how long, how loud, and what becomes of it.
import { requestRecordingPermissionsAsync } from 'expo-audio'
import { useKeepAwake } from 'expo-keep-awake'
import { openSettings } from 'expo-linking'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { AppState, BackHandler, View } from 'react-native'
import Reanimated, { FadeIn, FadeOut } from 'react-native-reanimated'
import { Path, Svg } from 'react-native-svg'
import { withUniwind } from 'uniwind'
import { formatDuration } from '@client/format'
import type { KeptFile } from '@client/kept'
import { Button, Dot, haptic, Text } from '@ui'
import { ArrowUp, Pencil, X } from '@ui/icons'
import { Voice } from '../../modules/phone'
import { asKept, copy } from '../files'
import { say } from '../toast'

const MAX_MS = 5 * 60_000
/** a button that was only touched */
const MIN_MS = 500
/** how often it listens how loud it is */
const STEP_MS = 80

/** Whether the microphone may be used; asks, and leads to the phone's settings once Android doesn't ask any more. */
export async function mayRecord() {
  const { granted, canAskAgain } = await requestRecordingPermissionsAsync()
  if (!granted && !canAskAgain) say('The microphone is off for igor.', { label: 'Settings', onPress: () => void openSettings() })
  return granted
}

/** `onEnd`: what was said, to be sent or to be read first; null: it's thrown away. It comes even when the chat is left meanwhile. */
export function Recording({ onEnd }: { onEnd: (note: KeptFile | null, isToSend: boolean) => void }) {
  useKeepAwake()
  const [ms, setMs] = useState(0)
  /** how loud it was, 0 to 1, newest last */
  const [levels, setLevels] = useState<number[]>([])
  const startedAt = useRef(0)
  const isOver = useRef(false)

  const end = useEffectEvent(async (how: 'send' | 'read' | 'drop') => {
    if (isOver.current) return
    isOver.current = true
    const isNote = how !== 'drop' && Date.now() - startedAt.current > MIN_MS
    const uri = await Voice.stop()
    let note: KeptFile | null = null
    if (isNote && uri) await asKept(copy([{ uri, name: 'Voice note.m4a' }]), (f) => (note = { ...f, isVoice: true }))
    onEnd(note, how === 'send')
  })

  useEffect(() => {
    const started = Voice.start().then(
      () => void (startedAt.current = Date.now()),
      () => {
        say('Couldn’t start the microphone.')
        void end('drop')
      },
    )
    const tick = setInterval(() => {
      if (!startedAt.current || isOver.current) return
      const ms = Date.now() - startedAt.current
      setMs(ms)
      setLevels((l) => [...l.slice(1 - SHOWN), Math.min(1, Voice.loudness() * 2)])
      if (ms >= MAX_MS) void end('read')
    }, STEP_MS)
    // in the back Android lets nobody listen
    const away = AppState.addEventListener('change', (to) => void (to === 'background' && end('read')))
    const back = BackHandler.addEventListener('hardwareBackPress', () => (void end('read'), true))
    return () => {
      clearInterval(tick)
      away.remove()
      back.remove()
      void started.then(() => end('read'))
    }
  }, [])

  const press = (how: 'send' | 'read' | 'drop') => () => {
    haptic(how === 'drop' ? 'no' : 'tap')
    void end(how)
  }
  return (
    <Moving entering={FadeIn.duration(150)} exiting={FadeOut.duration(120)} className="absolute inset-0 flex-row items-end rounded-[26px] bg-card p-[7px]">
      <Button variant="quiet" size="icon" icon={X} label="Throw it away" onPress={press('drop')} />
      <View accessibilityLiveRegion="polite" accessibilityLabel="Recording" accessible className="ml-1 h-9 flex-row items-center gap-2">
        <Dot tone="danger" pulse />
        <Text className="text-[14px] font-medium tabular-nums">{formatDuration(ms)}</Text>
      </View>
      <View className="mx-3 h-9 flex-1 items-end justify-center overflow-hidden">
        <Wave levels={levels} className="text-foreground/45" />
      </View>
      <Button variant="quiet" size="icon" icon={Pencil} label="Read it first" onPress={press('read')} />
      <View className="w-2" />
      <Button size="icon" icon={ArrowUp} label="Send" onPress={press('send')} />
    </Moving>
  )
}

const Moving = withUniwind(Reanimated.View)

/** as many as fit on a wide screen */
const SHOWN = 120
const BAR = 5
const HIGH = 28

/** The newest at the end. One path: it changes twelve times a second. */
const Wave = withUniwind(
  ({ levels, color }: { levels: number[]; color?: string }) => (
    <Svg width={SHOWN * BAR} height={HIGH}>
      <Path d={levels.map((level, i) => `M${(SHOWN - levels.length + i + 0.5) * BAR} ${(HIGH - level * 25) / 2}v${level * 25 + 0.1}`).join('')} stroke={color} strokeWidth={3} strokeLinecap="round" />
    </Svg>
  ),
  { color: { fromClassName: 'className', styleProperty: 'color' } },
)
