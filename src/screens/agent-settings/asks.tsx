import type { AgentDetail } from '@shared/api'
import type { ApprovalMode } from '@shared/types'
import { useSaveAgent } from '@client/save-agent'
import { Options, View } from '@ui'
import { ASKS } from './overview'

const WHAT: Record<ApprovalMode, string> = {
  smart: 'Before spending or deleting, and before writing to people when you didn’t just ask for it',
  always: 'Before every message, payment or deletion',
  never: 'They act on their own, every time',
}

export function Asks({ detail: { agent } }: { detail: AgentDetail }) {
  const save = useSaveAgent(agent.id)
  return (
    <View className="pt-4">
      <Options
        label="Asks first"
        value={agent.approvals}
        onChange={(approvals) => save.mutate({ approvals })}
        options={(['smart', 'always', 'never'] as const).map((value) => ({ value, label: ASKS[value], detail: WHAT[value] }))}
      />
    </View>
  )
}
