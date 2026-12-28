import { usePreventRemove } from 'expo-router'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Pressable, View as RNView, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'
import { KeyboardAwareScrollView, KeyboardStickyView, type KeyboardAwareScrollViewRef } from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { withUniwind } from 'uniwind'
import { useConnection } from '@client/connection'
import { cn } from '@client/format'
import { LIST } from '@screens/look'
import { Reconnecting } from '../reconnecting'
import { back, go, haptic } from './actions'
import { Appear, Button, Icon, Press, Text, View, type IconType } from './base'
import { Switch } from './fields'
import { ArrowLeft, Check, ChevronRight } from './icons'
import { Confirm } from './sheet'

const Scrolling = withUniwind(KeyboardAwareScrollView)

interface PageProps {
  title?: ReactNode
  /** a quieter line under the title */
  detail?: ReactNode
  /** beside the title */
  icon?: ReactNode
  actions?: ReactNode
  /** Back is something else here */
  leave?: { icon: IconType; label: string }
  /** it stays at its end while more comes, unless they scroll up */
  follows?: boolean
  children: ReactNode
}

/** A screen: its bar, and what's in it. */
export function Screen({ title, detail, icon, actions, leave, children }: PageProps) {
  const insets = useSafeAreaInsets()
  const isHere = useConnection() === 'here'
  return (
    <RNView className="flex-1 bg-background" style={{ paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }}>
      <RNView className="min-h-14 flex-row items-center gap-1 px-2 py-1">
        <Button variant="quiet" size="icon" icon={leave?.icon ?? ArrowLeft} label={leave?.label ?? 'Back'} onPress={back} />
        {icon ? <RNView className="mr-2">{icon}</RNView> : null}
        <RNView className="mr-2 min-h-10 min-w-0 flex-1 justify-center">
          {/* it's said where the title is, so it covers nothing else */}
          <RNView className={isHere ? undefined : 'opacity-0'}>
            {typeof title === 'string' ? (
              <Text heading className="truncate text-[18px] leading-tight font-semibold tracking-tight">
                {title}
              </Text>
            ) : (
              title
            )}
            {detail}
          </RNView>
          <Reconnecting />
        </RNView>
        {actions}
      </RNView>
      <RNView className="flex-1">
        {children}
        {/* what scrolls goes under the bar without an edge */}
        <RNView pointerEvents="none" className="absolute inset-x-0 top-0 h-4 bg-linear-to-b from-background to-background/0" />
      </RNView>
    </RNView>
  )
}

/** What a page has under it, in sight wherever it's scrolled to. */
const Under = createContext<(bar: ReactNode) => void>(() => {})

/** What scrolls: one column, and the keyboard never over what's typed in. */
export function Body({ children, className, follows }: { children: ReactNode; className?: string; follows?: boolean }) {
  const insets = useSafeAreaInsets()
  const scroller = useRef<KeyboardAwareScrollViewRef>(null)
  const isAtEnd = useRef(true)
  const isFlung = useRef(false)
  const [bar, setBar] = useState<ReactNode>(null)
  const stopped = ({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }: NativeSyntheticEvent<NativeScrollEvent>) => {
    isAtEnd.current = contentOffset.y + layoutMeasurement.height > contentSize.height - 80
  }
  return (
    <Under value={setBar}>
      <Scrolling
        className="flex-1"
        contentContainerClassName={cn('mx-auto w-full max-w-[640px] px-4 pt-2', className)}
        contentContainerStyle={{ paddingBottom: bar ? 24 : insets.bottom + 24 }}
        bottomOffset={bar ? 88 : 24}
        keyboardShouldPersistTaps="handled"
        ref={scroller}
        // not while they scroll, and it may go on after the finger is gone
        onScrollBeginDrag={() => (isAtEnd.current = false)}
        onScrollEndDrag={(e) => {
          isFlung.current = !!e.nativeEvent.velocity?.y
          if (!isFlung.current) stopped(e)
        }}
        onMomentumScrollEnd={(e) => {
          // it also ends when it was scrolled from here, and more may have come by then
          if (isFlung.current) stopped(e)
          isFlung.current = false
        }}
        onContentSizeChange={() => {
          if (follows && isAtEnd.current) scroller.current?.scrollToEnd()
        }}
      >
        {children}
      </Scrolling>
      {bar ? (
        <KeyboardStickyView offset={{ opened: insets.bottom }}>
          <RNView className="border-t border-border bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
            <RNView className="w-full max-w-[640px] self-center">{bar}</RNView>
          </RNView>
        </KeyboardStickyView>
      ) : null}
    </Under>
  )
}

export const Page = ({ children, follows, ...bar }: PageProps) => (
  <Screen {...bar}>
    <Body follows={follows}>{children}</Body>
  </Screen>
)

/** `typed`: something is there that would be lost. Going back asks first, whichever way. */
export function Unsaved({ typed }: { typed: boolean }) {
  const [leave, setLeave] = useState<{ again: () => void } | null>(null)
  usePreventRemove(typed, ({ repeat }) => setLeave({ again: repeat }))
  return (
    <Confirm
      open={!!leave}
      onClose={() => setLeave(null)}
      title="Discard?"
      action="Discard"
      destructive
      onConfirm={() => {
        setLeave(null)
        leave?.again()
      }}
    />
  )
}

export const Section = ({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) => (
  <View className="py-4">
    {title || action ? (
      <View className="mb-3 flex-row items-center gap-3">
        <Text heading className="min-w-0 flex-1 text-[15px] font-semibold tracking-tight">
          {title}
        </Text>
        {action}
      </View>
    ) : null}
    {children}
  </View>
)

interface RowProps {
  title: string
  /** a quieter line under the title */
  detail?: string
  icon?: ReactNode
  /** where it goes, in igor */
  href?: string
  onPress?: () => void
  /** at the end of it: a value, a button */
  children?: ReactNode
}

// -mt-px: in a box with a border, the first row's line is under the box's own
const ROW = '-mt-px min-h-14 flex-row items-center gap-3.5 border-t border-border py-3 pr-3 pl-4'

/** With a value beside it, it's the value that gives way. */
const RowText = ({ title, detail, hasValue }: Pick<RowProps, 'title' | 'detail'> & { hasValue?: boolean }) => (
  <View className={hasValue && !detail ? 'max-w-[75%] shrink-0' : 'min-w-0 flex-1'}>
    <Text className="text-[15px] font-medium">{title}</Text>
    {detail ? <Text className="text-[13px] text-muted-foreground">{detail}</Text> : null}
  </View>
)

/** One thing in a list. With `href` or `onPress` the whole row is the button. */
export function Row(props: RowProps) {
  const { icon, href, children } = props
  const onPress = href ? () => go(href) : props.onPress
  const inside = (
    <>
      {icon}
      <RowText {...props} hasValue={!!children} />
      {children ? (
        <View className="ml-auto min-w-0 shrink flex-row items-center gap-3.5">
          {typeof children === 'string' ? <Text className="min-w-0 shrink truncate text-[14px] text-muted-foreground">{children}</Text> : children}
        </View>
      ) : null}
      {onPress ? <Icon of={ChevronRight} className="text-subtle-foreground" /> : null}
    </>
  )
  return onPress ? (
    <Press onPress={onPress} className={cn(ROW, 'active:bg-accent/60 active:opacity-100')}>
      {inside}
    </Press>
  ) : (
    <View className={ROW}>{inside}</View>
  )
}

/** The whole row is the switch. */
export function SwitchRow({
  title,
  detail,
  icon,
  checked,
  onChange,
  disabled,
}: Omit<RowProps, 'href' | 'onPress' | 'children'> & { checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  const change = () => {
    haptic()
    onChange(!checked)
  }
  return (
    <Pressable onPress={change} disabled={disabled} accessibilityRole="switch" accessibilityState={{ checked, disabled }} className={cn(ROW, 'active:bg-accent/60')}>
      {icon}
      <RowText title={title} detail={detail} />
      <RNView pointerEvents="none" importantForAccessibility="no-hide-descendants">
        <Switch checked={checked} onChange={onChange} disabled={disabled} label={title} />
      </RNView>
    </Pressable>
  )
}

interface OptionsProps<T extends string> {
  value: T
  onChange: (value: T) => void
  options: { value: T; label: string; detail?: string; icon?: ReactNode }[]
  label: string
}

/** One of a few that have something to say. */
export const Options = <T extends string>({ value, onChange, options, label }: OptionsProps<T>) => (
  <RNView accessibilityRole="radiogroup" accessibilityLabel={label} className={LIST}>
    {options.map((o) => (
      <Pressable key={o.value} onPress={() => onChange(o.value)} accessibilityRole="radio" accessibilityState={{ checked: o.value === value }} className={cn(ROW, 'active:bg-accent/60')}>
        {o.icon}
        <RowText title={o.label} detail={o.detail} />
        <RNView className="size-[18px]">{o.value === value ? <Icon of={Check} className="size-[18px] text-brand-text" strokeWidth={2.5} /> : null}</RNView>
      </Pressable>
    ))}
  </RNView>
)

interface SaveBarProps {
  /** something was typed */
  show: boolean
  saving?: boolean
  /** it can't be saved like this */
  disabled?: boolean
  onSave: () => void
  onDiscard: () => void
  /** somebody else wrote in it meanwhile: keeps what both wrote, and saving is only what's here */
  onBoth?: () => void
}

/** The one way to save what was typed on a page. It's under it, over the keyboard. */
export function SaveBar({ show, ...bar }: SaveBarProps) {
  const put = useContext(Under)
  useEffect(() => put(show ? <Saving {...bar} /> : null))
  useEffect(() => () => put(null), [put])
  return <Unsaved typed={show} />
}

const Saving = ({ saving, disabled, onSave, onDiscard, onBoth }: Omit<SaveBarProps, 'show'>) => (
  <Appear className="flex-row justify-end gap-2">
    <Button variant="ghost" onPress={onDiscard} disabled={saving}>
      Discard
    </Button>
    {onBoth ? (
      <Button variant="outline" onPress={onSave} disabled={saving || disabled}>
        Use mine
      </Button>
    ) : null}
    <Button onPress={onBoth ?? onSave} loading={saving} disabled={disabled}>
      {onBoth ? 'Keep both' : 'Save'}
    </Button>
  </Appear>
)

export const Empty = ({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) => (
  <View className="items-center gap-1 px-6 py-10">
    {icon}
    <Text className="text-center text-[15px] font-medium">{title}</Text>
    {typeof children === 'string' ? <Text className="text-center text-[14px] text-muted-foreground">{children}</Text> : children}
  </View>
)

/** What should be here didn’t come. While igor can’t be reached there’s nothing to press: it comes by itself. */
export function LoadError({ text, onRetry, loading }: { text: string; onRetry: () => void; loading?: boolean }) {
  const isAway = useConnection() !== 'here'
  return (
    <View className="items-center gap-3 px-6 py-10">
      <Text className="text-center text-[14px] text-muted-foreground">{text}</Text>
      {isAway ? null : (
        <Button variant="outline" size="sm" onPress={onRetry} loading={loading}>
          Try again
        </Button>
      )}
    </View>
  )
}
