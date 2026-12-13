import { host } from '@client/host'
import { LAST_CHAT } from '../src/host'

const OPENED = 'opened'

/** Opened from its icon, the app is where it was left: in the last chat, with Home behind it. */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  const [, page, news] = /^(.*?)(?:[?&]n=([^&]*))?$/.exec(path)!
  const opened = JSON.parse(host.store.get(OPENED) ?? '[]') as string[]
  // started from the recent apps, Android opens the notification of back then once more
  const isOld = news && opened.includes(news)
  if (news && !isOld) host.store.set(OPENED, JSON.stringify([...opened, news].slice(-50)))
  const last = initial && (isOld || /^[a-z+]*:?\/*$/.test(page)) ? host.store.get(LAST_CHAT) : null
  return last ? `/a/${encodeURIComponent(last)}` : page
}
