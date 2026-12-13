// What igor says for a moment, over the composer: something went wrong, or was done and can be undone.
import { useEffect, useSyncExternalStore } from 'react'
import { AccessibilityInfo, View } from 'react-native'
import { KeyboardStickyView } from 'react-native-keyboard-controller'
import Reanimated, { FadeInDown, FadeOutDown } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { withUniwind } from 'uniwind'
import { Button, Press, Text } from './ui/base'

interface Said {
  message: string
  action?: { label: string; onPress: () => void }
}

let said: Said | null = null
const watchers = new Set<() => void>()
const set = (next: Said | null) => {
  said = next
  for (const fn of watchers) fn()
}
/** the height of what's at the bottom, which it stands on */
let floor = 0
export const setFloor = (height: number) => {
  floor = height
  for (const fn of watchers) fn()
}
export const say = (message: string, action?: Said['action']) => set({ message, action })
const watch = (fn: () => void) => {
  watchers.add(fn)
  return () => void watchers.delete(fn)
}

const Moving = withUniwind(Reanimated.View)

export function Toasts() {
  const now = useSyncExternalStore(watch, () => said)
  const over = useSyncExternalStore(watch, () => floor)
  const insets = useSafeAreaInsets()
  useEffect(() => {
    if (!now) return
    AccessibilityInfo.announceForAccessibility(now.message)
    const timer = setTimeout(() => set(null), now.action ? 6000 : 4000)
    return () => clearTimeout(timer)
  }, [now])
  return (
    <KeyboardStickyView offset={{ opened: insets.bottom }} pointerEvents="box-none" style={{ position: 'absolute', left: 16, right: 16, bottom: Math.max(insets.bottom + 68, over) + 8 }}>
      {now ? (
        <Moving key={now.message} entering={FadeInDown.duration(200)} exiting={FadeOutDown.duration(150)} className="w-full max-w-[480px] self-center">
          <Press onPress={() => set(null)} className="min-h-12 flex-row items-center gap-3 rounded-2xl border border-border bg-popover py-2 pr-2 pl-4 shadow-pop">
            <View className="min-w-0 flex-1">
              <Text className="text-[14px]">{now.message}</Text>
            </View>
            {now.action ? (
              <Button
                variant="ghost"
                size="sm"
                onPress={() => {
                  now.action?.onPress()
                  set(null)
                }}
              >
                {now.action.label}
              </Button>
            ) : null}
          </Press>
        </Moving>
      ) : null}
    </KeyboardStickyView>
  )
}
