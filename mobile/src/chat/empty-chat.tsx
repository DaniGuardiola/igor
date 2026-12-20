import { useState } from 'react'
import { useBrains } from '@client/queries'
import { suggestionsFor } from '@client/suggestions'
import type { Agent } from '@shared/types'
import { Appear, Avatar, Button, go, Press, Text, View } from '@ui'

interface AskProps {
  agent: Agent
  onSend: (text: string) => void
  /** puts it in the box, to go on from there */
  onType: (text: string) => void
}

/** Whose chat this is, while nobody has said anything: the assistant does, as soon as it can. */
export function EmptyChat(props: AskProps) {
  const { agent } = props
  const brain = useBrains().data?.find((b) => b.id === agent.brain)
  return (
    <Appear className="grow items-center justify-center px-6 py-4">
      <Avatar name={agent.name} src={agent.avatar} colorOf={agent.folder} size={72} />
      <Text heading className="mt-4 truncate text-[22px] font-semibold tracking-tight">
        {agent.name}
      </Text>
      {!brain || brain.state === 'ready' ? null : brain.state === 'signed_out' ? (
        <View className="mt-6">
          <Button size="lg" onPress={() => go(`/settings/connect/${brain.id}`)}>
            {`Connect ${brain.name}`}
          </Button>
        </View>
      ) : (
        <Text className="mt-4 text-center text-[14px] text-muted-foreground">{brain.detail ?? `${brain.name} isn’t answering right now.`}</Text>
      )}
      <View className="mt-6 items-center">
        <Suggestions {...props} />
      </View>
    </Appear>
  )
}

/** First things to ask, once there is somebody to answer. */
export function Suggestions({ agent, onSend, onType }: AskProps) {
  const ready = useBrains().data?.find((b) => b.id === agent.brain)?.state === 'ready'
  // once they were waited for, their hello is about to come, and takes this place
  const [waited] = useState(!ready)
  if (!ready || waited) return null
  return (
    <Appear className="flex-row flex-wrap justify-center gap-2">
      {suggestionsFor(agent).map((s) => (
        <Press
          key={s}
          onPress={() => (s.endsWith('…') ? onType(s.slice(0, -1)) : onSend(s))}
          className="min-h-11 justify-center rounded-full border border-border bg-card px-4 py-2 shadow-soft active:bg-accent active:opacity-100"
        >
          <Text className="text-[14px]">{s}</Text>
        </Press>
      ))}
    </Appear>
  )
}
