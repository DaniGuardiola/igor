import type { Takeover } from '@shared/types'
import { Appear, Icon, Link, Text, View } from '@ui'
import { Hand, MonitorCheck } from '@ui/icons'
import { buttonBox, buttonText } from '../look'

/** "Needs your hands": the agent hit a captcha / login / 2FA and wants a human on its computer. */
export function TakeoverCard({ takeover, agentName }: { takeover: Takeover; agentName: string }) {
  const token = takeover.url.split('/').filter(Boolean).pop() ?? takeover.id
  if (takeover.status === 'done' || takeover.status === 'cancelled') {
    return (
      <View className="my-1.5 flex-row items-center gap-2">
        <Icon of={MonitorCheck} className="size-4 text-muted-foreground" />
        <Text className="text-[13px] text-muted-foreground">{takeover.status === 'done' ? 'You lent a hand on the computer' : 'Takeover cancelled'}</Text>
      </View>
    )
  }
  return (
    <Appear className="my-3 gap-3 rounded-2xl border border-brand/30 bg-brand-soft/60 p-4 sm:flex-row sm:items-center">
      <View className="min-w-0 flex-row items-start gap-3 sm:flex-1">
        <View className="size-9 shrink-0 items-center justify-center rounded-full bg-brand">
          <Icon of={Hand} className="size-[18px] text-brand-foreground" />
        </View>
        <View className="min-w-0 flex-1">
          <Text className="text-[15px] font-medium">{agentName} needs your hands</Text>
          <Text className="mt-0.5 text-[14px] text-muted-foreground">{takeover.reason}</Text>
        </View>
      </View>
      <Link href={`/takeover/${token}`} className={buttonBox({ variant: 'brand' })}>
        <Text className={buttonText({ variant: 'brand' })}>Open the computer</Text>
      </Link>
    </Appear>
  )
}
