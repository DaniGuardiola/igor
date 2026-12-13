// igor's address on the web (Settings → Web access): a Cloudflare Tunnel to this machine with Cloudflare Access
// in front. igor checks every visitor's Access sign-in itself (http/auth.ts); this is the values that takes,
// and whether they work.
import type { RemoteAccess, WebAccess, WebAccessCheck } from '@shared/types'
import { savedSettings, updateSettings } from './config'
import { kvGet, kvSet } from './db'

export class WebAccessError extends Error {}

const VISIT = 'web-access.last-visit'
const READABLE = 'web-access.screen-reads'

export function remoteAccess(): RemoteAccess {
  const s = savedSettings()
  return { publicUrl: s.publicUrl ?? '', teamDomain: s.access?.teamDomain ?? '', aud: s.access?.aud ?? '', viewAud: s.access?.viewAud ?? '', viewUrl: s.computer?.viewOrigin ?? '' }
}

export const webAccess = (): WebAccess => ({ remote: remoteAccess(), lastVisitAt: kvGet<string>(VISIT) })

let noted = 0
/** Somebody came in through Access: the whole way works. */
export function noteVisit(now = Date.now()) {
  if (now - noted < 60_000) return
  noted = now
  kvSet(VISIT, new Date(now).toISOString())
}

/** The screen's page, which belongs to the assistants, says whether it can read the sign-in it was opened with. */
export const noteScreenReads = (readable: boolean) => kvSet(READABLE, readable)

const isLocalName = (host: string) => host === 'localhost' || /\.(local|localhost|internal)$/.test(host) || /^[\d.]+$/.test(host) || host.startsWith('[') || !host.includes('.')

function address(text: string, what: string): string {
  const full = /^[a-z]+:\/\//i.test(text) ? text : `https://${text}`
  let url: URL
  try {
    url = new URL(full)
  } catch {
    throw new WebAccessError(`${what} isn’t a web address. It looks like https://igor.example.com.`)
  }
  if (url.protocol !== 'https:') throw new WebAccessError(`${what} has to start with https://.`)
  if (isLocalName(url.hostname)) throw new WebAccessError(`${what} has to be a name on the internet, like igor.example.com.`)
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.port) throw new WebAccessError(`${what} is only the name, with nothing after it: https://${url.hostname}`)
  return url.origin
}

function team(text: string): string {
  // "my-team" and "my-team.cloudflareaccess.com" are what Cloudflare's own pages show
  const name = text.replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  const host = (name.includes('.') ? name : `${name}.cloudflareaccess.com`).toLowerCase()
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(host)) throw new WebAccessError('The team domain looks like my-team.cloudflareaccess.com. It is in Cloudflare Zero Trust, under Settings.')
  return `https://${host}`
}

function tag(text: string): string {
  if (!/^[0-9a-f]{64}$/i.test(text)) throw new WebAccessError('The audience tag is 64 letters and digits. Copy it from the Access application, where it is called Application Audience (AUD) Tag.')
  return text.toLowerCase()
}

function viewAddress(text: string, publicUrl: string): string {
  const url = address(text, 'The screen’s address')
  if (url === publicUrl) throw new WebAccessError("The screen needs an address of its own, so that nothing in the assistants' computer can act as igor.")
  return url
}

/** What somebody typed, as igor needs it. Throws with what to fix. */
export function cleanRemoteAccess(input: RemoteAccess): RemoteAccess {
  const [publicUrl, teamDomain, aud, viewAud, viewUrl] = [input.publicUrl, input.teamDomain, input.aud, input.viewAud, input.viewUrl].map((v) => v.trim())
  if (!publicUrl && !teamDomain && !aud && !viewUrl) return { publicUrl, teamDomain, aud, viewAud: '', viewUrl }
  const missing = [!publicUrl && 'igor’s address', !teamDomain && 'the team domain', !aud && 'the audience tag'].filter(Boolean)
  if (missing.length) throw new WebAccessError(`Still missing: ${missing.join(' and ')}. Without Cloudflare Access igor lets nobody in from outside.`)
  const igor = address(publicUrl, 'igor’s address')
  return { publicUrl: igor, teamDomain: team(teamDomain), aud: tag(aud), viewAud: viewUrl && viewAud && tag(viewAud), viewUrl: viewUrl && viewAddress(viewUrl, igor) }
}

/** Counts at once: nothing has to be restarted. */
export function saveRemoteAccess(input: RemoteAccess): WebAccess {
  const r = cleanRemoteAccess(input)
  updateSettings({
    publicUrl: r.publicUrl,
    access: { teamDomain: r.teamDomain, aud: r.aud, viewAud: r.viewAud },
    computer: { viewOrigin: r.viewUrl },
  })
  kvSet(VISIT, null)
  kvSet(READABLE, null)
  noted = 0
  return webAccess()
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>

const ask = (get: Fetch, url: string) => get(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { accept: 'text/html' } })

/**
 * Asks an address like a stranger would. Access answers a stranger itself, with its sign-in page, whose address names the
 * team and this very application. That says everything except whether the tunnel reaches igor, which the first visit does.
 */
async function signInAt(url: string, get: Fetch): Promise<{ host: string; team: string; aud: string }> {
  const host = new URL(url).hostname
  let res: Response
  try {
    res = await ask(get, url)
  } catch {
    throw new WebAccessError(`${host} doesn’t answer. Is the name set up for your tunnel in Cloudflare? A new one takes a few minutes.`)
  }
  void res.body?.cancel()
  let to: URL | null = null
  try {
    to = new URL(res.headers.get('location') ?? '', url)
  } catch {}
  if (!to?.pathname.startsWith('/cdn-cgi/access/login')) throw new WebAccessError(`Cloudflare Access isn’t in front of ${host}. Add it to your Access application. igor lets nobody in without it.`)
  return { host, team: to.origin, aud: to.searchParams.get('kid') ?? '' }
}

async function guarded(url: string, r: Pick<RemoteAccess, 'teamDomain' | 'aud'>, get: Fetch): Promise<{ host: string; team: string; aud: string }> {
  const at = await signInAt(url, get)
  if (r.teamDomain && at.team !== r.teamDomain) throw new WebAccessError(`${at.host} asks for a sign-in with another team: ${new URL(at.team).hostname}.`)
  if (r.aud && at.aud && at.aud !== r.aud) throw new WebAccessError(`${at.host} belongs to another Access application than this audience tag.`)
  return at
}

/**
 * igor's address is all it takes: the sign-in page in front of it names the team and the application. Gives all the values
 * as igor needs them (`aud` is empty when it has to be asked for). The screen's may have an application of its own. Throws with what to fix.
 */
export async function lookAtRemoteAccess(input: Omit<RemoteAccess, 'teamDomain' | 'viewAud'>, get: Fetch = fetch): Promise<RemoteAccess> {
  const publicUrl = address(input.publicUrl.trim(), 'igor’s address')
  const viewUrl = input.viewUrl.trim() && viewAddress(input.viewUrl.trim(), publicUrl)
  const aud = input.aud.trim() && tag(input.aud.trim())
  const at = await guarded(publicUrl, { teamDomain: '', aud }, get)
  const r = { publicUrl, teamDomain: team(at.team), aud: aud || (at.aud && tag(at.aud)), viewAud: '', viewUrl }
  if (!viewUrl) return r
  const view = await guarded(viewUrl, { teamDomain: r.teamDomain, aud: '' }, get)
  return { ...r, viewAud: view.aud && view.aud !== r.aud ? tag(view.aud) : '' }
}

/** With one application for both addresses, the sign-in of the screen's opens igor, too. */
const readable = (r: RemoteAccess): WebAccessCheck => ({
  ok: false,
  text: `What runs in the computer could read your Cloudflare sign-in from its screen, and open igor with it. Switch on HttpOnly in the cookie settings of your Access application, sign out at ${new URL(r.publicUrl).hostname}/cdn-cgi/access/logout, and open the screen again.`,
})

/** Does what's saved work? */
export async function checkRemoteAccess(r: RemoteAccess = remoteAccess(), get: Fetch = fetch): Promise<WebAccessCheck[]> {
  if (!r.publicUrl) return [{ ok: false, text: 'igor has no address on the web yet.' }]
  const check = (url: string, what: string, aud: string) =>
    guarded(url, { ...r, aud }, get).then(
      ({ host }) => ({ ok: true, text: `${what} is at ${host}, behind your Cloudflare sign-in.` }),
      (e: Error) => ({ ok: false, text: e.message }),
    )
  const keys = async (): Promise<WebAccessCheck | null> => {
    try {
      const res = await ask(get, `${r.teamDomain}/cdn-cgi/access/certs`)
      if (res.ok && Array.isArray(((await res.json()) as { keys?: unknown }).keys)) return null
    } catch {}
    return { ok: false, text: `Cloudflare doesn’t know the team ${new URL(r.teamDomain).hostname}, or igor can’t reach it now.` }
  }
  const [known, igor, view] = await Promise.all([keys(), check(r.publicUrl, 'igor', r.aud), r.viewUrl ? check(r.viewUrl, 'The computer’s screen', r.viewAud || r.aud) : null])
  return [known, igor, view, r.viewUrl && !r.viewAud && kvGet<boolean>(READABLE) ? readable(r) : null].filter((c) => c !== null)
}
