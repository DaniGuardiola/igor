// What the screens of connecting something have in common: its picture, a title, what's wrong, and the end.
import { useEffect, useEffectEvent, type ReactNode } from 'react'
import { ConnectorIcon } from '@screens/icons'
import { Appear, Icon, Pop, Spinner, Text, View } from '@ui'
import { Check } from '@ui/icons'

/** long enough to see that it worked, and as whom */
const SEEN = 1500

export const StepTitle = ({ children }: { children: ReactNode }) => (
  <Text heading className="text-center text-[24px] leading-tight font-semibold tracking-tight text-balance">
    {children}
  </Text>
)

/** Its picture, with a check once it's connected. */
export const Emblem = ({ connected, children }: { connected: boolean; children: ReactNode }) => (
  <View className="mb-6 items-center">
    <View className="relative">
      {children}
      {connected ? (
        <Pop className="absolute -right-2 -bottom-2">
          <View className="size-8 items-center justify-center rounded-full border-2 border-background bg-success">
            <Icon of={Check} className="size-4 text-background" strokeWidth={3} />
          </View>
        </Pop>
      ) : null}
    </View>
  </View>
)

/** A logo on the paper it was drawn for, in both themes; a plug when there is none. */
export const IconTile = ({ name, small }: { name: string | null; small?: boolean }) => {
  const logo = !!name?.startsWith('/')
  return (
    <View
      className={`items-center justify-center border ${small ? 'size-10 rounded-xl' : 'size-16 rounded-[20px] shadow-soft'} ${logo ? 'border-black/8 bg-white dark:border-transparent' : 'bg-card'}`}
    >
      <ConnectorIcon name={name} className={logo ? (small ? 'size-6' : 'size-10') : small ? 'size-5 text-muted-foreground' : 'size-7 text-muted-foreground'} />
    </View>
  )
}

/** "Proton Drive is connected", and as whom. `onSeen`: it goes on by itself. */
export function Connected({
  name,
  account,
  extra,
  trouble,
  onSeen,
  children,
}: {
  name: string
  account: string | null
  extra?: string | null
  /** why it doesn't work right now */
  trouble?: string | null
  onSeen?: () => void
  children?: ReactNode
}) {
  const seen = useEffectEvent(() => onSeen?.())
  const leaves = !!onSeen
  useEffect(() => {
    if (!leaves) return
    const t = setTimeout(() => seen(), SEEN)
    return () => clearTimeout(t)
  }, [leaves])
  return (
    <View>
      <View role="status">
        <StepTitle>{trouble ? `${name} isn’t working` : `${name} is connected`}</StepTitle>
        {account ? <Text className="mt-3 text-center text-[16px] break-words">{account}</Text> : null}
        {trouble || extra ? <Text className="mt-1 text-center text-[14.5px] text-pretty text-muted-foreground">{trouble ?? extra}</Text> : null}
      </View>
      {children ? <View className="mt-8 w-full max-w-xs items-center gap-3 self-center">{children}</View> : null}
    </View>
  )
}

/** before there's a step: as high as one */
export const Moment = () => (
  <View className="h-41 items-center justify-center">
    <Spinner className="size-6" />
  </View>
)

export const Waiting = ({ children = 'Waiting for you' }: { children?: string }) => (
  <Appear className="flex-row items-center justify-center gap-2">
    <Spinner className="size-3.5" />
    <Text className="text-[13.5px] text-muted-foreground">{children}</Text>
  </Appear>
)

export const Problem = ({ children }: { children: ReactNode }) => (
  <View role="alert">
    <Text className="text-center text-[13.5px] leading-snug break-words text-destructive">{children}</Text>
  </View>
)
