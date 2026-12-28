import '../global.css'
import '../src/host'
import '../src/cache'
import '../src/theme'
import '../src/call-line'
import { QueryClientProvider } from '@tanstack/react-query'
import { router, Stack, usePathname, type ErrorBoundaryProps, type Href } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { Component, useEffect, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useCSSVariable } from 'uniwind'
import { openAppEvents, useAppEvents } from '@client/app-events'
import { useCall } from '@client/call'
import { queryClient, usePhones, useService } from '@client/queries'
import { useUnsent } from '@client/use-thread'
import { CallElsewhere } from '@screens/chat/call-bar'
import { API } from '@shared/api'
import { Button, go, Text } from '@ui'
import { Screen } from '@ui/page'
import { useIsViewing, Viewer } from '../src/chat/viewer'
import { putOnList } from '../src/connect'
import { useIgor } from '../src/host'
import { SignIn } from '../src/igor-page'
import { useNotifications } from '../src/notifications'
import { useAsked } from '../src/sign-in'
import { Toasts } from '../src/toast'
import { update } from '../src/version'

// back leads home from wherever the app was opened
export const unstable_settings = { anchor: 'index' }

export default function Layout() {
  const background = useCSSVariable('--color-background') as string
  const isConnected = !!useIgor()
  const isSigningIn = !!useAsked()
  const isViewing = useIsViewing()
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: background }}>
      <KeyboardProvider>
        <QueryClientProvider client={queryClient}>
          <StatusBar style="auto" />
          <View style={{ flex: 1 }} importantForAccessibility={isSigningIn ? 'no-hide-descendants' : 'auto'}>
            <View style={{ flex: 1 }} importantForAccessibility={isViewing ? 'no-hide-descendants' : 'auto'}>
              <OnCall>
                <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: background } }} screenLayout={({ children }) => <Contained>{children}</Contained>}>
                  <Stack.Protected guard={isConnected}>
                    <Stack.Screen name="index" />
                    <Stack.Screen name="a/[slug]/index" />
                    <Stack.Screen name="a/[slug]/panel" />
                    <Stack.Screen name="a/[slug]/plan/[id]" />
                    <Stack.Screen name="a/[slug]/t/[id]" />
                    <Stack.Screen name="a/[slug]/settings/index" />
                    <Stack.Screen name="a/[slug]/settings/[section]" />
                    <Stack.Screen name="new" />
                    <Stack.Screen name="search" />
                    <Stack.Screen name="plugins/index" />
                    <Stack.Screen name="plugins/[id]/index" />
                    <Stack.Screen name="plugins/[id]/connect" />
                    <Stack.Screen name="connectors/index" />
                    <Stack.Screen name="connectors/[id]" />
                    <Stack.Screen name="settings/index" />
                    <Stack.Screen name="settings/[section]" />
                    <Stack.Screen name="settings/connect/[brain]" />
                    <Stack.Screen name="settings/connect/matrix" />
                    <Stack.Screen name="web" />
                    <Stack.Screen name="share" options={{ presentation: 'transparentModal', animation: 'none', contentStyle: { backgroundColor: 'transparent' } }} />
                    <Stack.Screen name="+not-found" />
                  </Stack.Protected>
                  <Stack.Protected guard={!isConnected}>
                    <Stack.Screen name="connect" options={{ animation: 'fade' }} />
                  </Stack.Protected>
                </Stack>
              </OnCall>
            </View>
            {isConnected ? <Igor /> : null}
            <Viewer />
            <Toasts />
          </View>
          <SignIn />
        </QueryClientProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  )
}

/** A call goes on in every page. Where it isn't seen, its sign is above the page, which moves down for it. */
function OnCall({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets()
  const isUnseen = useCall()?.isShown === false
  const [isElsewhere, setElsewhere] = useState(false)
  const page = usePathname()
  const toChat = (slug: string) => {
    const chat = `/a/${encodeURIComponent(slug)}`
    // from one of its own pages it's the one they came from
    if (page.startsWith(`${chat}/`)) router.dismissTo(chat as Href)
    else go(chat)
  }
  useEffect(() => {
    if (!isUnseen) return setElsewhere(false)
    // not while the call only begins, or the next page still comes in
    const timer = setTimeout(setElsewhere, 400, true)
    return () => clearTimeout(timer)
  }, [isUnseen])
  return (
    <SafeAreaInsetsContext.Provider value={isElsewhere ? { ...insets, top: 0 } : insets}>
      {isElsewhere ? (
        <View className="items-center bg-background pb-1" style={{ paddingTop: insets.top + 4 }}>
          <CallElsewhere onOpen={toChat} />
        </View>
      ) : null}
      <View style={{ flex: 1 }}>{children}</View>
    </SafeAreaInsetsContext.Provider>
  )
}

const openEvents = (follow: Parameters<typeof openAppEvents>[0]) => openAppEvents(follow, true)

/** What goes on as long as this phone is connected to one; and what to see when it and this app are too far apart. */
function Igor() {
  useAppEvents(queryClient, openEvents)
  useUnsent()
  useNotifications()
  // asked for whenever they change: a phone that was taken off the list hears it then
  usePhones()
  useEffect(() => void putOnList(), [])
  const igor = useService().data
  if (!igor || igor.api === API) return null
  return (
    <View className="absolute inset-0 items-center justify-center gap-5 bg-background px-6">
      {igor.api > API ? (
        <>
          <Text className="text-center text-[22px] font-semibold tracking-tight">Update the app</Text>
          <Button size="lg" onPress={() => update(igor.version)}>
            Get it
          </Button>
        </>
      ) : (
        <Text className="text-center text-[22px] font-semibold tracking-tight">Update igor on your Mac</Text>
      )}
    </View>
  )
}

/** A page that fails takes only itself along: Back and every link still work. */
class Contained extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })
  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <Screen>
        <Failed onRetry={() => this.setState({ failed: false })} />
      </Screen>
    )
  }
}

// what's around the pages
export const ErrorBoundary = ({ retry }: ErrorBoundaryProps) => <Failed onRetry={() => void retry()} />

const Failed = ({ onRetry }: { onRetry: () => void }) => (
  <View className="flex-1 items-center justify-center gap-5 bg-background px-6">
    <Text className="text-center text-[20px] font-semibold tracking-tight">This page didn’t work</Text>
    <Button onPress={onRetry}>Try again</Button>
  </View>
)
