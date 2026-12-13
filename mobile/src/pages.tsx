// A few pages side by side: their names in the bar, and a finger goes from one to the next.
import { useEffect, useState, type ReactNode } from 'react'
import { Pressable, useWindowDimensions, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Reanimated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { scheduleOnRN } from 'react-native-worklets'
import { withUniwind } from 'uniwind'
import { cn } from '@client/format'
import { haptic } from '@ui'
import { Icon, Words, type IconType } from '@ui/base'
import { Body } from '@ui/page'

const Moving = withUniwind(Reanimated.View)
const SOFT = { duration: 260, easing: Easing.bezier(0.32, 0.72, 0, 1) }

export function usePages(count: number, first: number) {
  const [at, setAt] = useState(Math.max(0, first))
  /** where it is, also halfway between two */
  const place = useSharedValue(at)
  const still = useReducedMotion()
  return {
    count,
    at,
    place,
    settle: setAt,
    show(i: number) {
      setAt(i)
      place.set(still ? i : withTiming(i, SOFT))
    },
  }
}
type PagesNow = ReturnType<typeof usePages>

export function Tabs({ of: { at, place, count, show }, label, tabs }: { of: PagesNow; label: string; tabs: { label: string; icon: IconType }[] }) {
  const window = useWindowDimensions()
  const [width, setWidth] = useState(0)
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: (place.get() * width) / count }] }))
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label} className="ml-1 rounded-full bg-muted p-1">
      <View className="flex-row" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {width ? <Moving style={[{ width: width / count }, thumb]} className="absolute inset-y-0 rounded-full bg-segment shadow-soft" /> : null}
        {tabs.map((t, i) => (
          <Pressable
            key={t.label}
            onPress={() => show(i)}
            hitSlop={{ top: 8, bottom: 8 }}
            accessibilityRole="tab"
            accessibilityLabel={t.label}
            accessibilityState={{ selected: i === at }}
            className="h-9 flex-1 flex-row items-center justify-center gap-1.5"
          >
            {/* large words take its place */}
            {window.width / window.fontScale > 340 ? <Icon of={t.icon} className={cn('size-4', i === at ? 'text-foreground' : 'text-muted-foreground')} /> : null}
            <Words className={cn('shrink text-[13px] font-medium', i === at ? 'text-foreground' : 'text-muted-foreground')}>{t.label}</Words>
          </Pressable>
        ))}
      </View>
    </View>
  )
}

/** Each scrolls by itself. The others are made once the first is there. A row in it that a finger pushes away goes first. */
export function Pages({ of: { count, at, place, settle }, children }: { of: PagesNow; children: (i: number) => ReactNode }) {
  const window = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const width = window.width - insets.left - insets.right
  const [first] = useState(at)
  const [isThere, setThere] = useState(false)
  useEffect(() => {
    const t = setTimeout(setThere, 350, true)
    return () => clearTimeout(t)
  }, [])
  const from = useSharedValue(at)
  const arrive = (i: number) => {
    settle(i)
    if (i !== at) haptic()
  }
  const swipe = Gesture.Pan()
    .activeOffsetX([-16, 16])
    .failOffsetY([-12, 12])
    .onStart(() => from.set(Math.round(place.get())))
    .onUpdate((e) => {
      const to = from.get() - e.translationX / width
      const over = to < 0 ? to : to > count - 1 ? to - (count - 1) : 0
      // past the last one it only gives a little
      place.set(to - over * 0.8)
    })
    .onEnd((e) => {
      // a third of the way is enough, and less when it's thrown
      const went = from.get() - (1.5 * e.translationX) / width - e.velocityX / width / 4
      const to = Math.max(0, Math.min(count - 1, Math.max(from.get() - 1, Math.min(from.get() + 1, Math.round(went)))))
      place.set(withTiming(to, SOFT))
      scheduleOnRN(arrive, to)
    })
  const row = useAnimatedStyle(() => ({ transform: [{ translateX: -place.get() * width }] }))
  return (
    <GestureDetector gesture={swipe}>
      <Reanimated.View style={[{ flex: 1, flexDirection: 'row', width: width * count }, row]}>
        {Array.from({ length: count }, (_, i) => (
          <View key={i} style={{ width }} importantForAccessibility={i === at ? 'auto' : 'no-hide-descendants'}>
            {isThere || i === first || i === at ? <Body className="px-2">{children(i)}</Body> : null}
          </View>
        ))}
      </Reanimated.View>
    </GestureDetector>
  )
}
