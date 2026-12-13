import { useFocusEffect } from 'expo-router'
import { useCallback, type ReactNode } from 'react'
import { ScrollView, View as Box } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { humanError } from '@client/api'
import { useAssistants, useOpenTakeover } from '@client/attention'
import { host } from '@client/host'
import { usePluginsNeedYou } from '@client/plugins'
import { useAgents, useComputer } from '@client/queries'
import { useNow } from '@client/use-now'
import { AssistantRow } from '@screens/assistant-row'
import { Button, Dot, go, Icon, LoadError, Press, Skeleton, Text, View, type IconType } from '@ui'
import { Monitor, Plug, Plus, Search, Settings } from '@ui/icons'
import { LAST_CHAT } from '../src/host'
import { Logo } from '../src/logo'
import { Reconnecting } from '../src/reconnecting'

const ROW = 'mx-2 min-h-12 flex-row items-center gap-3.5 rounded-2xl px-3 active:bg-accent active:opacity-100'

export default function Home() {
  const insets = useSafeAreaInsets()
  // left here, the app opens here
  useFocusEffect(useCallback(() => host.store.set(LAST_CHAT, null), []))
  const isSetUp = useAgents().data?.length !== 0
  return (
    <Box className="flex-1 bg-background" style={{ paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }}>
      <View className="h-14 flex-row items-center gap-2.5 pr-2 pl-5">
        <Logo size={26} />
        <Text heading className="flex-1 text-[18px] font-semibold tracking-tight">
          igor
        </Text>
        <Button variant="quiet" size="icon" icon={Search} label="Search" onPress={() => go('/search')} />
        <View className="absolute inset-x-0 top-2">
          <Reconnecting />
        </View>
      </View>
      <View className="flex-1">
        {isSetUp ? (
          <ScrollView contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom + 8 }}>
            <View className="w-full max-w-[640px] flex-1 self-center">
              <Assistants />
              <View className="min-h-6 flex-1" />
              <Places />
            </View>
          </ScrollView>
        ) : (
          <View className="flex-1 items-center justify-center gap-6 px-6 pb-20">
            <Logo size={64} />
            <Text className="text-center text-[22px] font-semibold tracking-tight">Finish on your Mac</Text>
          </View>
        )}
      </View>
    </Box>
  )
}

function Assistants() {
  const agents = useAgents()
  const all = useAssistants()
  const now = useNow()
  if (agents.error && !agents.data) return <LoadError text={humanError(agents.error)} onRetry={() => void agents.refetch()} loading={agents.isFetching} />
  return (
    <View role="list">
      {agents.data
        ? all.map((a) => (
            <Press key={a.agent.id} onPress={() => go(`/a/${encodeURIComponent(a.agent.slug)}`)} className={ROW}>
              <View className="flex-1 flex-row py-2.5">
                <AssistantRow of={a} now={now} large />
              </View>
            </Press>
          ))
        : [0, 1, 2].map((i) => (
            <View key={i} className={ROW}>
              <View className="flex-1 flex-row items-center gap-3.5 py-2.5">
                <Skeleton className="size-12 rounded-full" />
                <Skeleton className="h-4 w-28" />
              </View>
            </View>
          ))}
      <Press onPress={() => go('/new')} className={ROW}>
        <View className="flex-row items-center gap-3.5 py-2.5">
          <View className="size-12 items-center justify-center rounded-full border border-dashed border-border-strong">
            <Icon of={Plus} className="size-5 text-muted-foreground" />
          </View>
          <Text className="text-[16px] text-muted-foreground">New assistant</Text>
        </View>
      </Press>
    </View>
  )
}

function Places() {
  const computer = useComputer().data?.state
  const takeover = useOpenTakeover()
  const pluginsNeedYou = usePluginsNeedYou()
  return (
    <View className="border-t border-border pt-2">
      <Place to="/plugins" icon={Plug} name="Plugins">
        {pluginsNeedYou ? <Dot tone="warning" label="Needs you" /> : null}
      </Place>
      <Place to="/computer" icon={Monitor} name="Computer">
        <Dot tone={takeover ? 'warning' : computer === 'running' ? 'success' : computer === 'starting' ? 'brand' : 'neutral'} pulse={!!takeover} />
      </Place>
      <Place to="/settings" icon={Settings} name="Settings" />
    </View>
  )
}

const Place = ({ to, icon, name, children }: { to: string; icon: IconType; name: string; children?: ReactNode }) => (
  <Press onPress={() => go(to)} className={ROW}>
    <Icon of={icon} className="size-5 text-muted-foreground" />
    <View className="flex-1">
      <Text className="text-[15px]">{name}</Text>
    </View>
    {children}
  </Press>
)
