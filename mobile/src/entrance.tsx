// How the first screen comes in, as on the web (src/web/welcome/frame.tsx): igor's mark draws itself in the middle, where Android's
// splash screen had it, and goes up to its place while the rest appears, one part after the other.
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useWindowDimensions, View, type HostInstance } from 'react-native'
import Reanimated, { clamp, Easing, useAnimatedStyle, useDerivedValue, useReducedMotion, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated'
import { DrawnLogo } from './logo'

/** as big as the splash screen's (app.config.ts) */
const SPLASH = 96
const SIZE = 64

// In milliseconds. The splash screen takes 400 to fade.
const DRAW = { at: 350, for: 1150 }
const DOT = { at: 400, for: 1150 }
const RISE = { at: 1450, for: 750 }
const PARTS = { at: 1850, for: 500, apart: 90 }
const END = 2800

const draw = Easing.bezierFn(0.45, 0, 0.2, 1)
const rise = Easing.bezierFn(0.5, 0, 0.1, 1)
const appear = Easing.bezierFn(0.2, 0.7, 0.2, 1)

const during = (time: number, step: { at: number; for: number }) => {
  'worklet'
  return clamp((time - step.at) / step.for, 0, 1)
}

/** Its clock. Without `plays`, or with Android's "Remove animations", everything is in its place from the start. */
export function useEntrance(plays: boolean) {
  const still = useReducedMotion() || !plays
  const time = useSharedValue(still ? END : 0)
  useEffect(() => time.set(withTiming(END, { duration: still ? 0 : END, easing: Easing.linear })), [time, still])
  return time
}

export function Mark({ time }: { time: SharedValue<number> }) {
  const { height } = useWindowDimensions()
  const place = useRef<HostInstance>(null)
  /** from its place to the middle of the window */
  const way = useSharedValue<number | null>(null)
  useLayoutEffect(() => place.current?.measureInWindow((_x, y, _width, own) => way.set(height / 2 - y - own / 2)), [way, height])
  const ring = useDerivedValue(() => draw(during(time.get(), DRAW)))
  const dot = useDerivedValue(() => draw(during(time.get(), DOT)))
  const style = useAnimatedStyle(() => {
    const left = 1 - rise(during(time.get(), RISE))
    const by = way.get()
    return { opacity: left && by === null ? 0 : 1, transform: [{ translateY: left * (by ?? 0) }, { scale: 1 + left * (SPLASH / SIZE - 1) }] }
  })
  return (
    <View ref={place} collapsable={false} style={{ width: SIZE, height: SIZE }}>
      <Reanimated.View style={style}>
        {/* drawn big and shown small, so it's sharp at both sizes */}
        <View style={{ width: SPLASH, height: SPLASH, margin: (SIZE - SPLASH) / 2, transform: [{ scale: SIZE / SPLASH }] }}>
          <DrawnLogo size={SPLASH} ring={ring} dot={dot} />
        </View>
      </Reanimated.View>
    </View>
  )
}

/** The `order`th to appear. Until then it can't be pressed. */
export function Part({ time, order, children }: { time: SharedValue<number>; order: number; children: ReactNode }) {
  const style = useAnimatedStyle(() => {
    const at = appear(during(time.get(), { at: PARTS.at + order * PARTS.apart, for: PARTS.for }))
    return { opacity: at, transform: [{ translateY: 10 * (1 - at) }], pointerEvents: at ? 'auto' : 'none' }
  })
  return <Reanimated.View style={style}>{children}</Reanimated.View>
}
