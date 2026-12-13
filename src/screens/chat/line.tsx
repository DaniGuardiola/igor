import type { ReactNode } from 'react'
import { Icon, Text, View, type IconType } from '@ui'
import { Check } from '@ui/icons'

/** Something that's over: one quiet line. */
export function Line({ icon, children, after }: { icon: ReactNode; children: ReactNode; after?: ReactNode }) {
  return (
    <View className="max-w-full min-w-0 flex-row items-center gap-2">
      <View className="size-4 shrink-0 items-center justify-center">{icon}</View>
      <Text className="min-w-0 shrink truncate text-[13px] text-muted-foreground">{children}</Text>
      {after}
    </View>
  )
}

export const Quiet = ({ of, className = 'size-3.5 text-muted-foreground' }: { of: IconType; className?: string }) => <Icon of={of} className={className} strokeWidth={2} />

export const Done = () => (
  <View className="size-4 items-center justify-center rounded-full bg-success-soft">
    <Icon of={Check} className="size-2.5 text-success" strokeWidth={3} />
  </View>
)
