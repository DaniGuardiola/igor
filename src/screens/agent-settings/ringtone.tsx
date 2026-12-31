import { useMutation } from '@tanstack/react-query'
import type { AgentDetail } from '@shared/api'
import { ringtoneOf, ringtonePath, RINGTONES, type Ringtone } from '@shared/ring'
import { apiUrl } from '@client/api'
import { useVoice } from '@client/queries'
import { useSaveAgent } from '@client/save-agent'
import { Options, play, Text, View } from '@ui'

const USUAL = 'usual'

/** What plays when they call. Choosing one plays it, also the one that's chosen. */
export function RingtoneOf({ detail: { agent } }: { detail: AgentDetail }) {
  const save = useSaveAgent(agent.id)
  const usual = ringtoneOf(useVoice().data?.ringtone)
  const hear = useMutation({ mutationFn: (id: Ringtone) => play(apiUrl(ringtonePath(id))) })
  const choose = (id: Ringtone | typeof USUAL) => {
    const own = id === USUAL ? null : id
    hear.mutate(own ?? usual)
    if (own !== agent.ringtone) save.mutate({ ringtone: own })
  }
  return (
    <View className="gap-3 pt-4">
      <Text className="text-[14px] leading-relaxed text-muted-foreground">{`What you hear when ${agent.name} calls you. Press one to listen.`}</Text>
      <Options
        label="Ringtone"
        value={agent.ringtone === null ? USUAL : ringtoneOf(agent.ringtone)}
        onChange={choose}
        options={[
          { value: USUAL, label: 'The usual one', detail: `${RINGTONES.find((r) => r.id === usual)!.name}, chosen in Settings under Calls` },
          ...RINGTONES.map((r) => ({ value: r.id, label: r.name })),
        ]}
      />
    </View>
  )
}
