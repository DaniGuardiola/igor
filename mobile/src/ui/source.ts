import { host } from '@client/host'
import { nearby } from '../files'

/** Where a picture or a file is, with what lets this phone in. igor wants to know who asks; nobody else is told. `src`: a path of igor's, or a whole address. */
export function source(src: string): { uri: string; headers?: Record<string, string> } {
  const here = nearby(src)
  if (here) return { uri: here }
  const uri = src.startsWith('/') ? host.address + src : src
  return uri.startsWith(`${host.address}/`) ? { uri, headers: host.headers() } : { uri }
}
