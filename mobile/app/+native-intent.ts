import { getLinkingURL } from 'expo-linking'
import { router, type Href } from 'expo-router'
import { KeyboardController } from 'react-native-keyboard-controller'
import { host } from '@client/host'
import { LAST_CHAT } from '../src/host'

const OPENED = 'opened'

/** Opened from its icon, the app is where it was left: in the last chat, with Home behind it. */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  // when Android ended the app meanwhile, `path` is what it was started with back then, and this the notification that was tapped now
  const url = (initial && getLinkingURL()) || path
  const [, page, news] = /^(.*?)(?:[?&]n=([^&]*))?$/.exec(url)!
  const opened = JSON.parse(host.store.get(OPENED) ?? '[]') as string[]
  // brought back from the recent apps, it's the one that was tapped back then once more
  const isOld = news && opened.includes(news)
  if (news && !isOld) host.store.set(OPENED, JSON.stringify([...opened, news].slice(-50)))
  if (!initial) {
    void show(page.replace(/^[a-z+]*:?\/*/, '/') as Href)
    return null
  }
  if (!isOld && !/^[a-z+]*:?\/*$/.test(page)) return page
  const last = host.store.get(LAST_CHAT)
  return last ? `/a/${encodeURIComponent(last)}` : '/'
}

/** A notification's chat takes the place of the one that was open: back leads home. */
async function show(to: Href) {
  // a list that comes up while the keyboard goes jumps; and Android doesn't always say that it's gone
  await Promise.race([KeyboardController.dismiss(), new Promise((r) => setTimeout(r, 500))])
  if (router.canDismiss()) router.dismissTo(to)
  else router.navigate(to)
}
