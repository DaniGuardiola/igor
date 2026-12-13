import { router } from 'expo-router'
import { useMakeAssistant, useNewAssistant } from '@client/new-assistant'
import { isConnected } from '@client/brains'
import { useBrains } from '@client/queries'
import { NewAssistantFields } from '@screens/new-assistant'
import { Providers } from '@screens/settings/providers'
import { brainIcons, Button, go, Page, View } from '@ui'

/** An assistant, made in one form */
export default function NewAssistant() {
  const brains = useBrains().data
  const [assistant, setAssistant] = useNewAssistant()
  const make = useMakeAssistant()
  const connected = brains?.filter(isConnected) ?? []
  const brain = connected.find((b) => b.id === assistant.brain) ?? connected[0]
  const name = assistant.name.trim()
  const isMaking = make.isPending || make.isSuccess
  const meet = () => {
    if (name && brain && !isMaking) make.mutate({ ...assistant, brain: brain.id }, { onSuccess: ({ slug }) => router.replace({ pathname: '/a/[slug]', params: { slug } }) })
  }
  return (
    <Page title="New assistant">
      {brains && !brain ? (
        // whose models they think with comes first
        <Providers onOpen={(b) => go(`/settings/connect/${b.id}`)} />
      ) : (
        <View className="pt-8">
          <NewAssistantFields value={{ ...assistant, brain: brain?.id ?? null }} onChange={setAssistant} onSubmit={meet} brains={connected} logos={brainIcons} />
          <View className="mt-8 items-center">
            <Button size="lg" loading={isMaking} disabled={!name || !brain} onPress={meet}>
              {name ? `Meet ${name}` : 'Meet them'}
            </Button>
          </View>
        </View>
      )}
    </Page>
  )
}
