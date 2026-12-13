import { getLinkingURL } from 'expo-linking'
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
  if (!initial || !(isOld || /^[a-z+]*:?\/*$/.test(page))) return page
  const last = host.store.get(LAST_CHAT)
  return last ? `/a/${encodeURIComponent(last)}` : '/'
}
