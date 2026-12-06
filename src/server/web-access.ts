// igor's address on the web (Settings → Web access): a Cloudflare Tunnel to this machine with Cloudflare Access
// in front. igor checks every visitor's Access sign-in itself (http/auth.ts); this is the four values that takes,
// and whether they work.
import type { RemoteAccess, WebAccess, WebAccessCheck } from '@shared/types'
import { savedSettings, updateSettings } from './config'
import { kvGet, kvSet } from './db'

export class WebAccessError extends Error {}

const VISIT = 'web-access.last-visit'

export function remoteAccess(): RemoteAccess {
  const s = savedSettings()
  return { publicUrl: s.publicUrl ?? '', teamDomain: s.access?.teamDomain ?? '', aud: s.access?.aud ?? '', viewUrl: s.computer?.viewOrigin ?? '' }
}

export const webAccess = (): WebAccess => ({ remote: remoteAccess(), lastVisitAt: kvGet<string>(VISIT) })

let noted = 0
/** Somebody came in through Access: the whole way works. */
export function noteVisit(now = Date.now()) {
  if (now - noted < 60_000) return
  noted = now
  kvSet(VISIT, new Date(now).toISOString())
}

const isLocalName = (host: string) => host === 'localhost' || /\.(local|localhost|internal)$/.test(host) || /^[\d.]+$/.test(host) || host.startsWith('[') || !host.includes('.')

function address(text: string, what: string): string {
  const full = /^[a-z]+:\/\//i.test(text) ? text : `https://${text}`
  let url: URL
  try {
    url = new URL(full)
  } catch {
    throw new WebAccessError(`${what} isn't a web address. It looks like https://igor.example.com.`)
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

/** What somebody typed, as igor needs it. Throws with what to fix. */
export function cleanRemoteAccess(input: RemoteAccess): RemoteAccess {
  const [publicUrl, teamDomain, aud, viewUrl] = [input.publicUrl, input.teamDomain, input.aud, input.viewUrl].map((v) => v.trim())
  if (!publicUrl && !teamDomain && !aud && !viewUrl) return { publicUrl, teamDomain, aud, viewUrl }
  const missing = [!publicUrl && "igor's address", !teamDomain && 'the team domain', !aud && 'the audience tag'].filter(Boolean)
  if (missing.length) throw new WebAccessError(`Still missing: ${missing.join(' and ')}. Without Cloudflare Access igor lets nobody in from outside.`)
  if (!/^[0-9a-f]{64}$/i.test(aud)) throw new WebAccessError('The audience tag is 64 letters and digits. Copy it from the Access application, where it is called Application Audience (AUD) Tag.')
  const clean = { publicUrl: address(publicUrl, "igor's address"), teamDomain: team(teamDomain), aud: aud.toLowerCase(), viewUrl: viewUrl && address(viewUrl, "The screen's address") }
  if (clean.viewUrl === clean.publicUrl) throw new WebAccessError("The screen needs an address of its own, so that nothing in the assistants' computer can act as igor.")
  return clean
}

/** Counts at once: nothing has to be restarted. */
export function saveRemoteAccess(input: RemoteAccess): WebAccess {
  const r = cleanRemoteAccess(input)
  updateSettings({
    publicUrl: r.publicUrl,
    access: { teamDomain: r.teamDomain, aud: r.aud },
    computer: { viewOrigin: r.viewUrl, viewHost: r.viewUrl && new URL(r.viewUrl).hostname },
  })
  kvSet(VISIT, null)
  noted = 0
  return webAccess()
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>

/**
 * Asks the addresses like a stranger would. Access answers a stranger itself, with its sign-in page for this
 * very application; that says everything except whether the tunnel reaches igor, which the first visit does.
 */
export async function checkRemoteAccess(r: RemoteAccess = remoteAccess(), get: Fetch = fetch): Promise<WebAccessCheck[]> {
  if (!r.publicUrl) return [{ ok: false, text: "igor has no address on the web yet." }]
  const ask = (url: string) => get(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { accept: 'text/html' } })
  const guarded = async (url: string, what: string): Promise<WebAccessCheck> => {
    const host = new URL(url).hostname
    let res: Response
    try {
      res = await ask(url)
    } catch {
      return { ok: false, text: `${host} doesn't answer. Is the name set up for your tunnel in Cloudflare? A new one takes a few minutes.` }
    }
    void res.body?.cancel()
    let to: URL | null = null
    try {
      to = new URL(res.headers.get('location') ?? '', url)
    } catch {}
    if (!to?.pathname.startsWith('/cdn-cgi/access/login')) {
      return { ok: false, text: `Cloudflare Access isn't in front of ${host}. Add it to your Access application. igor lets nobody in without it.` }
    }
    if (to.origin !== r.teamDomain) return { ok: false, text: `${host} asks for a sign-in with another team (${to.hostname}) than the one above.` }
    const aud = to.searchParams.get('kid')
    if (aud && aud !== r.aud) return { ok: false, text: `${host} belongs to another Access application than the audience tag above.` }
    return { ok: true, text: `${what} is at ${host}, behind your Cloudflare sign-in.` }
  }
  const keys = async (): Promise<WebAccessCheck | null> => {
    try {
      const res = await ask(`${r.teamDomain}/cdn-cgi/access/certs`)
      if (res.ok && Array.isArray(((await res.json()) as { keys?: unknown }).keys)) return null
    } catch {}
    return { ok: false, text: `Cloudflare doesn't know the team ${new URL(r.teamDomain).hostname}, or igor can't reach it now.` }
  }
  const [team, igor, view] = await Promise.all([keys(), guarded(r.publicUrl, 'igor'), r.viewUrl ? guarded(r.viewUrl, "The computer's screen") : null])
  return [team, igor, view].filter((c) => c !== null)
}
