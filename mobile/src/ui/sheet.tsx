import { useEffect, useState, type ReactNode } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View as RNView } from 'react-native'
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import Reanimated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { withUniwind } from 'uniwind'
import { scheduleOnRN } from 'react-native-worklets'
import { cn } from '@client/format'
import { Button, Icon, Press, Text, type IconType } from './base'
import { Check, MoreHorizontal } from './icons'

const Moving = withUniwind(Reanimated.View)
const SOFT = { duration: 300, easing: Easing.bezier(0.32, 0.72, 0, 1) }

interface SheetProps {
  open: boolean
  onClose: () => void
  title?: string
  children?: ReactNode
  /** stays in sight under what scrolls */
  footer?: ReactNode
}

/** Comes up from the bottom. Back, a tap beside it and a pull down close it. It never has a text field: what is typed in is a page. */
export function Sheet({ open, onClose, title, children, footer }: SheetProps) {
  const [shown, setShown] = useState(open)
  if (open && !shown) setShown(true)
  const window = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const height = useSharedValue(window.height)
  const gone = useSharedValue(1) // 0: up, 1: out of sight

  useEffect(() => {
    if (!shown) return
    gone.set(
      withTiming(open ? 0 : 1, SOFT, (done) => {
        if (done && !open) scheduleOnRN(setShown, false)
      }),
    )
  }, [open, shown, gone])

  const pull = Gesture.Pan()
    .onUpdate((e) => gone.set(Math.max(0, e.translationY / height.get())))
    .onEnd((e) => {
      const away = e.velocityY > 600 || gone.get() > 0.35
      gone.set(withTiming(0, SOFT))
      if (away) scheduleOnRN(onClose)
    })
  const shade = useAnimatedStyle(() => ({ opacity: 1 - gone.get() }))
  const panel = useAnimatedStyle(() => ({ transform: [{ translateY: gone.get() * height.get() }] }))

  if (!shown) return null
  return (
    <Modal transparent statusBarTranslucent navigationBarTranslucent animationType="none" onRequestClose={onClose}>
      <GestureHandlerRootView style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Moving style={[StyleSheet.absoluteFill, shade]} className="bg-black/25 dark:bg-black/55">
          <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close" accessibilityRole="button" />
        </Moving>
        <Moving
          style={[{ maxHeight: window.height * 0.88, paddingBottom: insets.bottom }, panel]}
          onLayout={(e) => height.set(e.nativeEvent.layout.height)}
          accessibilityViewIsModal
          className="w-full max-w-[640px] self-center overflow-hidden rounded-t-2xl bg-popover"
        >
          <GestureDetector gesture={pull}>
            <RNView collapsable={false} className="px-5 pt-2.5 pb-1">
              <RNView className={cn('h-1 w-9 self-center rounded-full bg-border-strong', title && 'mb-3')} />
              {title ? (
                <Text heading className="text-[17px] font-semibold tracking-tight">
                  {title}
                </Text>
              ) : null}
            </RNView>
          </GestureDetector>
          <ScrollView className="shrink grow-0" contentContainerClassName="px-5 py-3">
            {children}
          </ScrollView>
          {footer ? <RNView className="flex-row justify-end gap-2 border-t border-border px-5 py-3.5">{footer}</RNView> : null}
        </Moving>
      </GestureHandlerRootView>
    </Modal>
  )
}

interface ConfirmProps {
  open: boolean
  onClose: () => void
  title: string
  text?: string
  /** what the button says */
  action: string
  onConfirm: () => void
  destructive?: boolean
  loading?: boolean
}

export const Confirm = ({ open, onClose, title, text, action, onConfirm, destructive, loading }: ConfirmProps) => (
  <Sheet
    open={open}
    onClose={onClose}
    title={title}
    footer={
      <>
        <Button variant="ghost" onPress={onClose}>
          Cancel
        </Button>
        <Button variant={destructive ? 'destructive' : 'primary'} onPress={onConfirm} loading={loading}>
          {action}
        </Button>
      </>
    }
  >
    {text ? <Text className="text-[14px] text-muted-foreground">{text}</Text> : null}
  </Sheet>
)

/** One thing to press in a sheet. */
export const Pick = ({ label, icon, onPress, chosen, destructive, disabled }: { label: string; icon?: IconType; onPress: () => void; chosen?: boolean; destructive?: boolean; disabled?: boolean }) => (
  <Press
    onPress={onPress}
    disabled={disabled}
    checked={chosen}
    className={cn('-mx-2 min-h-12 flex-row items-center gap-3 rounded-xl px-2 active:bg-accent active:opacity-100', disabled && 'opacity-45')}
  >
    {icon ? <Icon of={icon} className={cn('size-[18px] text-muted-foreground', destructive && 'text-destructive')} /> : null}
    <Text className={cn('min-w-0 flex-1', destructive && 'text-destructive')}>{label}</Text>
    {chosen ? <Icon of={Check} className="size-[18px] text-brand-text" strokeWidth={2.5} /> : null}
  </Press>
)

export interface MenuItem {
  label: string
  icon?: IconType
  onPress: () => void
  destructive?: boolean
  disabled?: boolean
}

/** A button with more to do behind it. */
export function Menu({ label, icon = MoreHorizontal, items }: { label: string; icon?: IconType; items: (MenuItem | null | false)[] }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="quiet" size="icon" icon={icon} label={label} onPress={() => setOpen(true)} />
      <Sheet open={open} onClose={() => setOpen(false)}>
        {items.map((i) =>
          i ? (
            <Pick
              key={i.label}
              {...i}
              onPress={() => {
                setOpen(false)
                i.onPress()
              }}
            />
          ) : null,
        )}
      </Sheet>
    </>
  )
}
