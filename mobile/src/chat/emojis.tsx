import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import Reanimated, { Easing, useAnimatedStyle, withTiming } from 'react-native-reanimated'
import { cn } from '@client/format'
import { MORE, QUICK, type Emoji } from '@client/reactions'
import { Icon } from '@ui'
import { Minus, Plus } from '@ui/icons'

const ROW = 52
const SOFT = { duration: 260, easing: Easing.bezier(0.32, 0.72, 0, 1) }
const CELL = 'h-full flex-1 items-center justify-center rounded-xl active:bg-accent'

interface EmojisProps {
  /** the ones it has */
  chosen: string[]
  onReact: (emoji: string) => void
}

/** The emoji to react with: a few, and a "+" that unfolds the rest. */
export function Emojis({ chosen, onReact }: EmojisProps) {
  const [open, setOpen] = useState(false)
  /** they stay while it folds */
  const [wasOpen, setWasOpen] = useState(false)
  const rest = useAnimatedStyle(() => ({ height: withTiming(open ? ROW * MORE.length : 0, SOFT) }))
  const cell = ({ emoji, name }: Emoji) => {
    const isChosen = chosen.includes(emoji)
    return (
      <Pressable
        key={emoji}
        onPress={() => onReact(emoji)}
        accessibilityRole="button"
        accessibilityLabel={name}
        accessibilityState={{ selected: isChosen }}
        className={cn(CELL, isChosen && 'bg-bubble')}
      >
        <Text allowFontScaling={false} className="text-[26px]">
          {emoji}
        </Text>
      </Pressable>
    )
  }
  return (
    <View role="group" aria-label="React" className="-mx-2 pb-2">
      <View className="flex-row" style={{ height: ROW }}>
        {QUICK.map(cell)}
        <Pressable
          onPress={() => {
            setOpen(!open)
            setWasOpen(true)
          }}
          accessibilityRole="button"
          accessibilityLabel="More"
          accessibilityState={{ expanded: open }}
          className={CELL}
        >
          <Icon of={open ? Minus : Plus} className="size-5 text-muted-foreground" />
        </Pressable>
      </View>
      <Reanimated.View style={[{ overflow: 'hidden' }, rest]} importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}>
        {wasOpen
          ? MORE.map((row) => (
              <View key={row[0]!.emoji} className="flex-row" style={{ height: ROW }}>
                {row.map(cell)}
              </View>
            ))
          : null}
      </Reanimated.View>
    </View>
  )
}
