// The pictures of a chat, each over the whole screen: it grows out of the small one and goes back into it.
import { Image } from 'expo-image'
import { StatusBar } from 'expo-status-bar'
import { createContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { BackHandler, Keyboard, StyleSheet, useWindowDimensions, View, type ViewInstance } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Reanimated, { clamp, Easing, FadeIn, interpolate, useAnimatedStyle, useSharedValue, withDecay, withTiming, type SharedValue } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { scheduleOnRN } from 'react-native-worklets'
import { saveFile, shareFile, type ChatFile } from '../files'
import { Icon, Press, Spinner, Text, type IconType } from '../ui/base'
import { ArrowLeft, Download, ImageOff, Share2 } from '../ui/icons'
import { source } from '../ui/source'

/** The pictures that can be swiped through from one of them. */
export const Gallery = createContext<() => ChatFile[]>(() => [])

/** How wide each is for its height, once it was seen: it has its place from the start the next time. */
export const ratios = new Map<string, number>()

interface Rect {
  x: number
  y: number
  width: number
  height: number
}
interface Opened {
  files: ChatFile[]
  at: number
  /** the small one it was opened from */
  from: ViewInstance | null
  rect: Rect | null
}

let opened: Opened | null = null
const watchers = new Set<() => void>()
const set = (next: Opened | null) => {
  opened = next
  for (const fn of watchers) fn()
}
const useOpened = () =>
  useSyncExternalStore(
    (fn) => {
      watchers.add(fn)
      return () => watchers.delete(fn)
    },
    () => opened,
  )
export const useIsViewing = () => !!useOpened()

/** Where it is on the screen; null when it isn't there any more. */
const rectOf = (view: ViewInstance | null) =>
  new Promise<Rect | null>((resolve) => {
    if (!view) return resolve(null)
    view.measureInWindow((x, y, width, height) => resolve(width && height ? { x, y, width, height } : null))
  })

export async function openPictures(files: ChatFile[], src: string, from: ViewInstance | null) {
  const rect = await rectOf(from)
  Keyboard.dismiss()
  set({
    files,
    at: Math.max(
      0,
      files.findIndex((f) => f.src === src),
    ),
    from,
    rect,
  })
}

/** Over everything else in the app. */
export function Viewer() {
  const o = useOpened()
  return o ? <Viewing {...o} /> : null
}

const GAP = 16
const MAX = 4
const DOUBLE = 2.5
/** a finger that moves more than this isn't tapping */
const STILL = 12
/** long enough for a picture that's on this phone */
const SOON = 200
const OPEN = { duration: 240, easing: Easing.bezier(0.2, 0, 0, 1) }
const SNAP = { duration: 220, easing: Easing.out(Easing.cubic) }

function Viewing({ files, at, from, rect }: Opened) {
  const { width: W, height: H } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const [n, setN] = useState(at)
  const [hasBar, setBar] = useState(true)
  const [, setSeen] = useState(0)
  const page = W + GAP
  const sizeOf = (f: ChatFile) => {
    const ratio = ratios.get(source(f.src).uri)
    return ratio ? { w: Math.min(W, H * ratio), h: Math.min(H, W / ratio) } : { w: W, h: H }
  }

  /** 0: the small one, 1: the whole of it */
  const open = useSharedValue(0)
  const home = useSharedValue(rect)
  const current = useSharedValue(at)
  const offset = useSharedValue(at * page)
  const scale = useSharedValue(1)
  const x = useSharedValue(0)
  const y = useSharedValue(0)
  /** how far it's pulled away */
  const drop = useSharedValue(0)
  const bar = useSharedValue(1)
  const { w, h } = sizeOf(files[n])
  const size = useSharedValue({ w, h })
  useEffect(() => size.set({ w, h }), [size, w, h])

  const isGrown = useRef(false)
  const grow = () => {
    if (isGrown.current) return
    isGrown.current = true
    open.set(withTiming(1, OPEN))
  }
  // it starts with the picture in it, if that doesn't take long
  useEffect(() => {
    const soon = setTimeout(grow, SOON)
    return () => clearTimeout(soon)
  }, [])
  useEffect(() => bar.set(withTiming(hasBar ? 1 : 0, { duration: 150 })), [bar, hasBar])
  // the phone was turned
  useEffect(() => {
    offset.set(current.get() * page)
    scale.set(1)
    x.set(0)
    y.set(0)
  }, [page, offset, current, scale, x, y])

  const close = async () => {
    isGrown.current = true
    home.set(n === at ? await rectOf(from) : null)
    for (const v of [x, y]) v.set(withTiming(0, OPEN))
    scale.set(withTiming(1, OPEN))
    open.set(withTiming(0, OPEN, () => scheduleOnRN(set, null)))
  }
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => (void close(), true))
    return () => back.remove()
  })

  const start = useSharedValue({ x: 0, y: 0, scale: 1, offset: 0, fx: 0, fy: 0, mode: 'page' as 'page' | 'pan' | 'drop' })
  const count = files.length
  /** how far it can be moved before its edge comes in */
  const room = (s: number) => {
    'worklet'
    const { w, h } = size.get()
    return { x: Math.max(0, (w * s - W) / 2), y: Math.max(0, (h * s - H) / 2) }
  }
  const turnTo = (to: number) => {
    'worklet'
    const changed = to !== current.get()
    offset.set(
      withTiming(to * page, SNAP, (done) => {
        if (!done || !changed) return
        current.set(to)
        scale.set(1)
        x.set(0)
        y.set(0)
        scheduleOnRN(setN, to)
      }),
    )
  }

  const pan = Gesture.Pan()
    .maxPointers(1)
    .onStart((e) => {
      const mode = scale.get() > 1.01 ? 'pan' : Math.abs(e.velocityX) > Math.abs(e.velocityY) ? 'page' : 'drop'
      start.set({ ...start.get(), x: x.get(), y: y.get(), offset: offset.get(), mode })
    })
    .onUpdate((e) => {
      const s = start.get()
      if (s.mode === 'drop') {
        x.set(e.translationX)
        drop.set(e.translationY)
        return
      }
      const r = room(scale.get())
      const to = s.x + e.translationX
      x.set(clamp(to, -r.x, r.x))
      if (s.mode === 'pan') y.set(clamp(s.y + e.translationY, -r.y, r.y))
      // past its edge the next one comes
      const over = to - x.get()
      const isEnd = over > 0 ? current.get() === 0 : current.get() === count - 1
      offset.set(s.offset - over * (isEnd ? 0.3 : 1))
    })
    .onEnd((e, done) => {
      const s = start.get()
      if (s.mode === 'drop') {
        if (done && (Math.abs(drop.get()) > 110 || Math.abs(e.velocityY) > 900)) return scheduleOnRN(close)
        x.set(withTiming(0, SNAP))
        drop.set(withTiming(0, SNAP))
        return
      }
      const moved = offset.get() - current.get() * page
      const way = moved > W * 0.35 || (moved > 8 && e.velocityX < -500) ? 1 : moved < -W * 0.35 || (moved < -8 && e.velocityX > 500) ? -1 : 0
      turnTo(clamp(current.get() + (done ? way : 0), 0, count - 1))
      if (s.mode !== 'pan' || way) return
      const r = room(scale.get())
      x.set(withDecay({ velocity: e.velocityX, clamp: [-r.x, r.x] }))
      y.set(withDecay({ velocity: e.velocityY, clamp: [-r.y, r.y] }))
    })

  const pinch = Gesture.Pinch()
    .onStart((e) => start.set({ ...start.get(), x: x.get(), y: y.get(), scale: scale.get(), fx: e.focalX - W / 2, fy: e.focalY - H / 2 }))
    .onUpdate((e) => {
      // one finger lifts before the other, and then that one is the middle
      if (e.numberOfPointers < 2) return
      const s = start.get()
      scale.set(clamp(s.scale * e.scale, 0.7, MAX * 1.3))
      const by = scale.get() / s.scale
      // what was between the fingers stays there
      x.set(e.focalX - W / 2 - (s.fx - s.x) * by)
      y.set(e.focalY - H / 2 - (s.fy - s.y) * by)
    })
    .onEnd(() => {
      const to = clamp(scale.get(), 1, MAX)
      const r = room(to)
      const by = to / scale.get()
      scale.set(withTiming(to, SNAP))
      x.set(withTiming(clamp(x.get() * by, -r.x, r.x), SNAP))
      y.set(withTiming(clamp(y.get() * by, -r.y, r.y), SNAP))
    })

  const twice = Gesture.Tap()
    .numberOfTaps(2)
    .maxDistance(STILL)
    .onEnd((e) => {
      const to = scale.get() > 1.01 ? 1 : DOUBLE
      const r = room(to)
      scale.set(withTiming(to, SNAP))
      x.set(withTiming(to === 1 ? 0 : clamp((W / 2 - e.x) * (to - 1), -r.x, r.x), SNAP))
      y.set(withTiming(to === 1 ? 0 : clamp((H / 2 - e.y) * (to - 1), -r.y, r.y), SNAP))
    })
  const once = Gesture.Tap()
    .maxDistance(STILL)
    .onEnd(() => scheduleOnRN(setBar, !hasBar))

  const shade = useAnimatedStyle(() => ({ opacity: open.get() * interpolate(Math.abs(drop.get()), [0, 400], [1, 0.4], 'clamp') }))
  const row = useAnimatedStyle(() => ({ transform: [{ translateX: -offset.get() }] }))
  const bars = useAnimatedStyle(() => ({ opacity: bar.get() * open.get() * interpolate(Math.abs(drop.get()), [0, 60], [1, 0], 'clamp') }))

  return (
    <View style={StyleSheet.absoluteFill}>
      <StatusBar style="light" />
      <Reanimated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'black' }, shade]} />
      <GestureDetector gesture={Gesture.Simultaneous(pinch, pan, Gesture.Exclusive(twice, once))}>
        <Reanimated.View collapsable={false} style={[StyleSheet.absoluteFill, row]}>
          {files.map((f, i) =>
            Math.abs(i - n) > 1 ? null : (
              <View key={i} style={{ position: 'absolute', left: i * page, width: W, height: H }} className="items-center justify-center">
                <Whole file={f} isOpened={i === at} {...sizeOf(f)} {...{ i, W, H, open, home, current, scale, x, y, drop }} onRatio={() => setSeen((s) => s + 1)} onHere={grow} />
              </View>
            ),
          )}
        </Reanimated.View>
      </GestureDetector>
      <Reanimated.View
        pointerEvents={hasBar ? 'box-none' : 'none'}
        style={[
          {
            position: 'absolute',
            left: 0,
            right: 0,
            top: 0,
            paddingTop: insets.top,
            paddingLeft: insets.left,
            paddingRight: insets.right,
            experimental_backgroundImage: 'linear-gradient(to bottom, #000a, #0000)',
          },
          bars,
        ]}
      >
        <View className="h-14 flex-row items-center gap-1 px-2">
          <Act icon={ArrowLeft} label="Back" onPress={() => void close()} />
          <Text className="min-w-0 flex-1 truncate px-1 text-[14px] font-medium text-white">{files[n].name}</Text>
          <Act icon={Share2} label="Share" onPress={() => void shareFile(files[n])} />
          <Act icon={Download} label="Save" onPress={() => void saveFile(files[n])} />
        </View>
      </Reanimated.View>
    </View>
  )
}

const Act = ({ icon, label, onPress }: { icon: IconType; label: string; onPress: () => void }) => (
  <Press label={label} onPress={onPress} className="size-10 items-center justify-center rounded-full">
    <Icon of={icon} className="size-5 text-white" />
  </Press>
)

interface WholeProps {
  file: ChatFile
  i: number
  /** the one that grows out of the small one */
  isOpened: boolean
  w: number
  h: number
  W: number
  H: number
  open: SharedValue<number>
  home: SharedValue<Rect | null>
  current: SharedValue<number>
  scale: SharedValue<number>
  x: SharedValue<number>
  y: SharedValue<number>
  drop: SharedValue<number>
  onRatio: () => void
  onHere: () => void
}

/** so many more dots than it needs, for a closer look */
const DETAIL = 2
/** the corners of a small one */
const ROUND = 16

function Whole({ file, i, isOpened, w, h, W, H, open, home, current, scale, x, y, drop, onRatio, onHere }: WholeProps) {
  const [state, setState] = useState<'coming' | 'here' | 'gone'>('coming')
  const from = source(file.src)
  const style = useAnimatedStyle(() => {
    if (i !== current.get()) return { width: w, height: h, borderRadius: 0, opacity: 1, transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }] }
    const at = open.get()
    const rect = isOpened ? home.get() : null
    const pulled = 1 - Math.min(0.25, Math.abs(drop.get()) / 1600)
    const small = rect ? Math.max(rect.width / w, rect.height / h) : 0.92
    const [toX, toY] = rect ? [rect.x + rect.width / 2 - W / 2, rect.y + rect.height / 2 - H / 2] : [0, 0]
    return {
      // the small one may show only its middle
      width: interpolate(at, [0, 1], [rect ? rect.width / small : w, w]),
      height: interpolate(at, [0, 1], [rect ? rect.height / small : h, h]),
      borderRadius: interpolate(at, [0, 1], [rect ? ROUND / small : 0, 0]),
      opacity: rect ? 1 : at,
      transform: [
        { translateX: interpolate(at, [0, 1], [toX, x.get()]) },
        { translateY: interpolate(at, [0, 1], [toY, y.get() + drop.get()]) },
        { scale: interpolate(at, [0, 1], [small, scale.get() * pulled]) },
      ],
    }
  })
  return (
    <Reanimated.View style={[{ alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }, style]}>
      {state === 'gone' ? (
        <Icon of={ImageOff} className="size-7 text-white/60" />
      ) : (
        <Image
          source={from}
          accessible
          accessibilityRole="image"
          accessibilityLabel={file.name}
          contentFit="contain"
          onLoad={(e) => {
            if (ratios.get(from.uri) === undefined) {
              ratios.set(from.uri, e.source.width / e.source.height)
              onRatio()
            }
            setState('here')
            if (isOpened) onHere()
          }}
          onError={() => setState('gone')}
          style={{ width: w * DETAIL, height: h * DETAIL, transform: [{ scale: 1 / DETAIL }] }}
        />
      )}
      {state === 'coming' ? (
        <Reanimated.View entering={FadeIn.delay(400)} pointerEvents="none" style={StyleSheet.absoluteFill}>
          <View className="flex-1 items-center justify-center">
            <Spinner className="size-6 text-white/70" />
          </View>
        </Reanimated.View>
      ) : null}
    </Reanimated.View>
  )
}
