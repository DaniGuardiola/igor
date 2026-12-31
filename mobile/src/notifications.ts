// Notifications on this phone. igor sends them and Android shows them, whether the app runs or not (modules/phone); this is the
// app's part: signing up for them, who the assistants are, the chat that needs none now, and the replies that didn't get out.
import Constants from 'expo-constants'
import { useEffect, useSyncExternalStore } from 'react'
import { Keyboard, Linking, PermissionsAndroid } from 'react-native'
import { chatFor } from '@client/chat'
import { host } from '@client/host'
import { useAgents, useService } from '@client/queries'
import { Phone } from '../modules/phone'
import { useIgor, wake } from './host'

const ASKED = 'asked-to-notify'

export function useNotifications() {
  const agents = useAgents().data
  const key = useService().data?.pushKey
  const id = useIgor()?.id
  useEffect(() => {
    if (!key || !id) return
    // each time: they may have been allowed in Android's settings meanwhile, or igor may not know this phone's newest address
    const signUp = () => void (Phone.mayNotify() && Phone.register(key))
    signUp()
    return host.onAwake((awake) => awake && signUp())
  }, [key, id])

  useEffect(() => {
    if (!agents) return
    void Phone.shortcuts(agents.map((a) => ({ chat: a.mainThreadId, name: a.name, avatar: a.avatar, folder: a.folder ?? a.name, path: `/a/${a.slug}` })))
    const send = () => {
      // until then the notification says that it isn't sent
      if (!host.awake()) return
      const ids = new Map(agents.map((a) => [a.mainThreadId, a.id]))
      for (const { id, chat, text } of Phone.unsent([...ids.keys()])) chatFor(chat, { agentId: ids.get(chat), isMain: true }).send(text, [], null, id)
    }
    send()
    const off = host.onAwake(send)
    const unsent = Phone.addListener('unsent', send)
    return () => {
      off()
      unsent.remove()
    }
  }, [agents])
}

/** Whether they're on, as it is when the app is back from Android's settings. */
export const useMayNotify = () =>
  useSyncExternalStore(
    (fn) => host.onAwake(fn),
    () => Phone.mayNotify(),
  )

/** An assistant that calls gets the whole screen: also from Android's settings. */
export const useMayRing = () =>
  useSyncExternalStore(
    (fn) => host.onAwake(fn),
    () => Phone.mayRing(),
  )

/** Where they're turned on and off: Android asks once, later only its settings can do it. */
export async function changeNotifications() {
  if (!Phone.mayNotify() && (await PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS')) === 'granted') return wake()
  await Linking.sendIntent('android.settings.APP_NOTIFICATION_SETTINGS', [{ key: 'android.provider.extra.APP_PACKAGE', value: Constants.expoConfig!.android!.package! }])
}

/** Once, when they wrote for the first time and will want to hear the answer. */
export function askToNotify() {
  if (host.store.get(ASKED) || Phone.mayNotify()) return
  host.store.set(ASKED, '1')
  // after the message went up, and the keyboard down: Android's question would jump with it
  setTimeout(Keyboard.dismiss, 900)
  setTimeout(() => void PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS'), 1200)
}

let shown: string | null = null
/** This chat is on the screen, until the returned function is called. */
export function lookAt(chat: string) {
  Phone.looking((shown = chat))
  return () => {
    if (shown === chat) Phone.looking((shown = null))
  }
}
