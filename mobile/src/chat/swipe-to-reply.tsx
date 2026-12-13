import type { ReactNode } from 'react'
import { View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Reanimated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import { withUniwind } from 'uniwind'
import { haptic, Icon } from '@ui'
import { Reply } from '@ui/icons'

const Moving = withUniwind(Reanimated.View)
/** from here on, letting go answers it */
const FAR = 56
const ARROW = 32
const BACK = { mass: 1, stiffness: 420, damping: 34 }

/** A message that a finger pulls to the right is answered. Without `onReply` it stays where it is. */
export function SwipeToReply({ onReply, children }: { onReply?: () => void; children: ReactNode }) {
  const by = useSharedValue(0)
  const height = useSharedValue(0)
  const finger = useSharedValue(0)
  const pull = Gesture.Pan()
    .enabled(!!onReply)
    // any other way is for the list, and for what scrolls sideways in the message
    .activeOffsetX(18)
    .failOffsetX(-8)
    .failOffsetY([-12, 12])
    .onBegin((e) => finger.set(e.y))
    .onUpdate((e) => {
      const x = Math.max(0, e.translationX)
      if (x >= FAR && by.get() < FAR) scheduleOnRN(haptic, 'tap')
      by.set(x < FAR ? x : FAR + (x - FAR) * 0.15)
    })
    .onFinalize((_, isDone) => {
      if (isDone && by.get() >= FAR) scheduleOnRN(onReply!)
      by.set(withSpring(0, BACK))
    })
  const message = useAnimatedStyle(() => ({ transform: [{ translateX: by.get() }] }))
  // beside the finger: of a long message the middle may be out of sight
  const arrow = useAnimatedStyle(() => {
    const much = Math.min(1, by.get() / FAR)
    return { top: Math.max(0, Math.min(height.get() - ARROW, finger.get() - ARROW / 2)), opacity: much, transform: [{ scale: 0.5 + much / 2 }] }
  })
  return (
    <GestureDetector gesture={pull}>
      <View collapsable={false} onLayout={(e) => height.set(e.nativeEvent.layout.height)}>
        <Moving pointerEvents="none" style={[{ width: ARROW, height: ARROW }, arrow]} className="absolute left-0 items-center justify-center rounded-full bg-muted">
          <Icon of={Reply} strokeWidth={2} />
        </Moving>
        <Reanimated.View style={message}>{children}</Reanimated.View>
      </View>
    </GestureDetector>
  )
}
