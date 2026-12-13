import type { ReactNode } from 'react'
import { View as RNView } from 'react-native'
import Swipeable from 'react-native-gesture-handler/ReanimatedSwipeable'
import { haptic } from './actions'
import { Icon } from './base'
import { Trash2 } from './icons'

const Bin = () => (
  <RNView className="flex-1 items-end justify-center bg-destructive pr-5">
    <Icon of={Trash2} className="size-[18px] text-white" />
  </RNView>
)

/** A row that a finger pushes to the left, out of the list. What can be done that way also has a button somewhere. */
export const Swipe = ({ onAway, children }: { onAway: () => void; children: ReactNode }) => (
  <Swipeable
    renderRightActions={Bin}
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
