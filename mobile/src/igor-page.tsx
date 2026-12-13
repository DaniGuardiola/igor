// The two web views: the sign-in in front of igor, and a page of igor's own that the app doesn't have.
// Both keep the library from opening other apps by itself (originWhitelist), and neither has an onMessage: a page in there,
// such as the screen of the computer the assistants control, could talk to the app with it.
import { router, type Href } from 'expo-router'
import { openBrowserAsync } from 'expo-web-browser'
import { useEffect, useRef, useState, useSyncExternalStore, type Ref } from 'react'
import { BackHandler, View } from 'react-native'
import { KeyboardAvoidingView } from 'react-native-keyboard-controller'
import Reanimated, { Easing, SlideInDown, SlideOutDown } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView, type WebViewProps } from 'react-native-webview'
import { useCSSVariable, withUniwind } from 'uniwind'
import { pageAt } from '@client/address'
import { host } from '@client/host'
import { back, Button, Spinner, Text } from '@ui'
import { X } from '@ui/icons'
import { Phone } from '../modules/phone'

const Moving = withUniwind(Reanimated.View)

function Web(props: WebViewProps & { ref?: Ref<WebView> }) {
  const background = useCSSVariable('--color-background') as string
  const [far, setFar] = useState(0)
  /** Android ended the process that draws pages: a new one */
  const [lives, setLives] = useState(1)
  return (
    <View className="flex-1 bg-background">
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <WebView<object>
          key={lives}
          originWhitelist={['*']}
          applicationNameForUserAgent="igor-phone"
          style={{ flex: 1, backgroundColor: background }}
          onLoadProgress={(e) => setFar(e.nativeEvent.progress)}
          onRenderProcessGone={() => setLives((n) => n + 1)}
          {...props}
        />
      </KeyboardAvoidingView>
      {far < 1 ? <View className="absolute top-0 left-0 h-0.5 bg-brand" style={{ width: `${far * 100}%` }} /> : null}
    </View>
  )
}

// ---- the sign-in ------------------------------------------------------------------------------------

let asked: { address: string; done: (isIn: boolean) => void } | null = null
const watchers = new Set<() => void>()
const set = (next: typeof asked) => {
  asked = next
  for (const fn of watchers) fn()
}
const watch = (fn: () => void) => {
  watchers.add(fn)
  return () => void watchers.delete(fn)
}

/** Opens the sign-in in front of this address. True: there is a new cookie for it, and `then` is done. Never by a link: it forgets the sign-in there was. */
export function signIn(address: string, then?: () => Promise<void>): Promise<boolean> {
  asked?.done(false)
  // so a cookie there means a new one; the team's stay, and where its session goes on nothing has to be typed
  Phone.dropCookies(address)
  return new Promise((resolve) =>
    set({
      address,
      done: async (isIn) => {
        // a wrong account isn't remembered
        if (!isIn) Phone.dropCookies()
        else await then?.()
        set(null)
        resolve(isIn)
      },
    }),
  )
}
export const useIsSigningIn = () => useSyncExternalStore(watch, () => !!asked)

/** Over everything, while it's asked for */
export function SignIn() {
  const now = useSyncExternalStore(watch, () => asked)
  return now ? (
    <Moving key={now.address} entering={SlideInDown.duration(300).easing(SOFT)} exiting={SlideOutDown.duration(220).easing(SOFT)} className="absolute inset-0 bg-background">
      <Door {...now} />
    </Moving>
  ) : null
}
const SOFT = Easing.bezier(0.32, 0.72, 0, 1)

function Door({ address, done }: NonNullable<typeof asked>) {
  const insets = useSafeAreaInsets()
  const [site, setSite] = useState(new URL(address).host)
  const isOver = useRef(false)
  const [isIn, setIn] = useState(false)
  const end = (isIn: boolean) => {
    if (isOver.current) return
    isOver.current = true
    setIn(isIn)
    done(isIn)
  }
  const onBack = useRef(() => end(false))
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      onBack.current()
      return true
    })
    return () => back.remove()
  }, [])
  /** Back at igor, with a cookie for it? Nothing of igor's is loaded here. */
  const see = (url: string) => {
    if (url.startsWith(`${address}/`)) {
      if (url.startsWith(`${address}/cdn-cgi/`) || !/(^|; )CF_Authorization=[^;]/.test(Phone.headers(address).cookie ?? '')) return false
      end(true)
      return true
    }
    if (url.startsWith('https://')) setSite(new URL(url).host)
    return false
  }
  return (
    <View className="flex-1" style={{ paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }} accessibilityViewIsModal>
      <View className="h-14 flex-row items-center gap-1 pr-4 pl-2">
        <Button variant="quiet" size="icon" icon={X} label="Close" onPress={() => end(false)} />
        <View className="min-w-0 flex-1">
          <Text heading className="text-[15px] leading-tight font-semibold tracking-tight">
            Sign in
          </Text>
          <Text className="truncate text-[12.5px] leading-tight text-muted-foreground">{site}</Text>
        </View>
      </View>
      {isIn ? (
        <View className="flex-1 items-center justify-center pb-14">
          <Spinner className="size-6" />
        </View>
      ) : (
        <View className="flex-1" style={{ paddingBottom: insets.bottom }}>
          <Web
            source={{ uri: `${address}/api/service` }}
            setSupportMultipleWindows={false}
            onShouldStartLoadWithRequest={({ url }) => !see(url) && url.startsWith('https://')}
            // Android doesn't always wait for the answer above
            onNavigationStateChange={({ url }) => void see(url)}
            onError={() => {
              host.error('Couldn’t open the sign-in')
              end(false)
            }}
          />
        </View>
      )}
    </View>
  )
}

// ---- a page of igor's -------------------------------------------------------------------------------

/** What the app draws itself. A page that leads there leads back to the app. */
const OURS = /^\/(a\/[^/]+(\/t\/[^/]+|\/settings(\/[^/]+)?)?|plugins(\/[^/]+)?|settings(\/(you|brains|voice|matrix|phones|web))?|new)?\/?$/

/** One of igor's pages that the app doesn't have. `onSignIn`: igor wants that first; true when it's done. */
export function IgorPage({ path, onSignIn }: { path: string; onSignIn: () => Promise<boolean> }) {
  const insets = useSafeAreaInsets()
  const uri = pageAt(host.address, path)
  const web = useRef<WebView>(null)
  const canGoBack = useRef(false)
  useEffect(() => {
    if (!uri) back()
    const pressed = BackHandler.addEventListener('hardwareBackPress', () => {
      if (canGoBack.current) web.current?.goBack()
      return canGoBack.current
    })
    return () => pressed.remove()
  }, [uri])
  const enter = async () => ((await onSignIn()) ? web.current?.reload() : back())
  /** true: the app has it */
  const leave = (url: string) => {
    const to = URL.parse(url)
    if (url === uri || to?.origin !== host.address || !OURS.test(to.pathname)) return false
    router.dismissTo((to.pathname + to.search) as Href)
    return true
  }
  if (!uri) return null
  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
      <Web
        ref={web}
        source={{ uri }}
        onShouldStartLoadWithRequest={({ url }) => {
          if (url.startsWith(`${host.address}/`)) return !leave(url)
          if (url.includes('/cdn-cgi/access/login')) void enter()
          else if (/^https?:/.test(url)) void openBrowserAsync(url)
          return false
        }}
        onOpenWindow={({ nativeEvent: { targetUrl } }) => void (/^https?:/.test(targetUrl) && openBrowserAsync(targetUrl))}
        onNavigationStateChange={(s) => {
          canGoBack.current = s.canGoBack
          leave(s.url)
        }}
      />
    </View>
  )
}
