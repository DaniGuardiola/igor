import type { Takeover } from '@shared/types'
import { Appear, Icon, Link, Text, View } from '@ui'
import { Hand } from '@ui/icons'
import { buttonBox, buttonText } from '../look'

/** "Needs your hands": the agent hit a captcha / login / 2FA and wants a human on its computer. */
export function TakeoverCard({ takeover, agentName }: { takeover: Takeover; agentName: string }) {
  return (
    <Appear className="gap-3 rounded-2xl border border-brand/30 bg-brand-soft/60 p-4 sm:flex-row sm:items-center">
      <View className="min-w-0 flex-row items-start gap-3 sm:flex-1">
        <View className="size-9 shrink-0 items-center justify-center rounded-full bg-brand">
          <Icon of={Hand} className="size-[18px] text-brand-foreground" />
        </View>
        <View className="min-w-0 flex-1">
          <Text className="text-[15px] font-medium">{agentName} needs your hands</Text>
          <Text className="mt-0.5 text-[14px] text-muted-foreground">{takeover.reason}</Text>
        </View>
      </View>
      <Link href={takeover.url} className={buttonBox({ variant: 'brand' })}>
        <Text className={buttonText({ variant: 'brand' })}>Open the computer</Text>
      </Link>
    </Appear>
  )
}
