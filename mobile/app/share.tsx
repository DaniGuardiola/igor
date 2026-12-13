import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { BackHandler } from 'react-native'
import { useAssistants, type AssistantNow } from '@client/attention'
import { useAgents } from '@client/queries'
import { Avatar, Press, Sheet, Text, View } from '@ui'
import { Files } from '../modules/phone'
import { put } from '../src/chat/composer'
import { asKept, copy } from '../src/files'

/** Something from another app: whose chat it goes to. There it waits in the composer. */
export default function Share() {
  const { at } = useLocalSearchParams<{ at?: string }>()
  return <Shared key={at} />
}

const lastAt = (a: AssistantNow) => a.thread?.last?.at ?? ''

function Shared() {
  const [given] = useState(() => {
    const it = Files.shared()
    return it && { text: it.text ?? '', copies: copy(it.uris.map((uri) => ({ uri }))) }
  })
  const agents = useAgents().data
  const all = [...useAssistants()].sort((a, b) => lastAt(b).localeCompare(lastAt(a)))
  const [open, setOpen] = useState(!!given)

  const choose = ({ agent }: AssistantNow) => {
    if (!given || !open) return
    setOpen(false)
    put(agent.mainThreadId, given.text, [])
    void asKept(given.copies, (f) => put(agent.mainThreadId, '', [f]))
    router.dismissTo(`/a/${encodeURIComponent(agent.slug)}`)
  }
  const isOver = !given || agents?.length === 0
  useEffect(() => {
    if (isOver) router.dismissTo('/')
  }, [isOver])
  const only = agents?.length === 1 ? all[0] : null
  useEffect(() => {
    if (only) choose(only)
  }, [only])

  return (
    <Sheet
      open={open && !only && !!agents}
      onClose={() => {
        setOpen(false)
        router.dismissTo('/')
        // back to the app it came from
        BackHandler.exitApp()
      }}
      title="Share with"
    >
      {all.map((a) => (
        <Press key={a.agent.id} onPress={() => choose(a)} className="-mx-2 min-h-14 flex-row items-center gap-3.5 rounded-2xl px-2 py-1.5 active:bg-accent active:opacity-100">
          <Avatar name={a.agent.name} src={a.agent.avatar} colorOf={a.agent.folder} size={40} />
          <View className="min-w-0 flex-1">
            <Text className="truncate text-[16px] font-medium">{a.agent.name}</Text>
            {a.agent.description ? <Text className="truncate text-[13px] text-muted-foreground">{a.agent.description}</Text> : null}
          </View>
        </Press>
      ))}
    </Sheet>
  )
}
