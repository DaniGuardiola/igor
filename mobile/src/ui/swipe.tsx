import type { ReactNode } from 'react'
import Swipeable from 'react-native-gesture-handler/ReanimatedSwipeable'
import Reanimated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated'
import { withUniwind } from 'uniwind'
import { haptic } from './actions'
import { Icon } from './base'
import { Trash2 } from './icons'

const Moving = withUniwind(Reanimated.View)

function Bin({ open }: { open: SharedValue<number> }) {
  // at rest nothing of it looks out from behind the row
  const shown = useAnimatedStyle(() => ({ opacity: open.get() > 0 ? 1 : 0 }))
  return (
    <Moving style={shown} className="flex-1 items-end justify-center bg-destructive pr-5">
      <Icon of={Trash2} className="size-[18px] text-white" />
    </Moving>
  )
}

/** A row that a finger pushes to the left, out of the list. What can be done that way also has a button somewhere. */
export const Swipe = ({ onAway, children }: { onAway: () => void; children: ReactNode }) => (
  <Swipeable
    renderRightActions={(open) => <Bin open={open} />}
    // to the right it's for what's around it
    dragOffsetFromLeft={10_000}
    rightThreshold={96}
    overshootRight={false}
    containerStyle={{ borderRadius: 12 }}
    onSwipeableOpen={() => {
      haptic()
      onAway()
    }}
  >
    {children}
  </Swipeable>
)
