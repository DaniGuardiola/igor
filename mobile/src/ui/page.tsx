import { useCanGoBack } from 'expo-router'
import type { ReactNode } from 'react'
import { Pressable, View as RNView } from 'react-native'
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { withUniwind } from 'uniwind'
import { useConnection } from '@client/connection'
import { cn } from '@client/format'
import { back, haptic } from './actions'
import { Button, Icon, Press, Text, View } from './base'
import { Switch } from './fields'
import { ArrowLeft, ChevronRight } from './icons'

const Body = withUniwind(KeyboardAwareScrollView)

/** A screen: its bar, and one column that scrolls. */
export function Page({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const insets = useSafeAreaInsets()
  const canGoBack = useCanGoBack()
  return (
    <RNView className="flex-1 bg-background" style={{ paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }}>
      <RNView className={cn('h-14 flex-row items-center gap-1 pr-2', canGoBack ? 'pl-2' : 'pl-4')}>
        {canGoBack ? <Button variant="quiet" size="icon" icon={ArrowLeft} label="Back" onPress={back} /> : null}
        <Text heading className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight">
          {title}
        </Text>
        {actions}
      </RNView>
      <Body
        className="flex-1"
        contentContainerClassName="mx-auto w-full max-w-[640px] px-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
        bottomOffset={24}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </Body>
    </RNView>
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
  onPress?: () => void
  /** at the end of it: a value, a button */
  children?: ReactNode
}

// -mt-px: in a box with a border, the first row's line is under the box's own
const ROW = '-mt-px min-h-14 flex-row items-center gap-3.5 border-t border-border py-3 pr-3 pl-4'

const RowText = ({ title, detail }: RowProps) => (
  <View className="min-w-0 flex-1">
    <Text className="text-[15px] font-medium">{title}</Text>
    {detail ? <Text className="text-[13px] text-muted-foreground">{detail}</Text> : null}
  </View>
)

/** One thing in a list. With `onPress` the whole row is the button. */
export function Row(props: RowProps) {
  const { icon, onPress, children } = props
  const inside = (
    <>
      {icon}
      <RowText {...props} />
      {typeof children === 'string' ? <Text className="max-w-[50%] truncate text-[14px] text-muted-foreground">{children}</Text> : children}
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
}: Omit<RowProps, 'onPress' | 'children'> & { checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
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

export const Empty = ({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) => (
  <View className="items-center gap-1 px-6 py-10">
    {icon}
    <Text className="text-center text-[15px] font-medium">{title}</Text>
    {typeof children === 'string' ? <Text className="text-center text-[14px] text-muted-foreground">{children}</Text> : children}
  </View>
)

/** What should be here didn’t come. While igor can’t be reached that’s why, and it comes by itself. */
export function LoadError({ text, onRetry, loading }: { text: string; onRetry: () => void; loading?: boolean }) {
  const isAway = useConnection() === 'away'
  return (
    <View className="items-center gap-3 px-6 py-10">
      <Text className="text-center text-[14px] text-muted-foreground">{isAway ? 'Can’t reach igor' : text}</Text>
      {isAway ? null : (
        <Button variant="outline" size="sm" onPress={onRetry} loading={loading}>
          Try again
        </Button>
      )}
    </View>
  )
}
