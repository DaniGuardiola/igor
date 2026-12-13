import { host } from '@client/host'
import { LAST_CHAT } from '../src/host'

/** Opened from its icon, the app is where it was left: in the last chat, with Home behind it. */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  const last = initial && /^[a-z+]*:?\/*$/.test(path) ? host.store.get(LAST_CHAT) : null
  return last ? `/a/${encodeURIComponent(last)}` : path
}
