// Google Find Hub trackers (unofficial): each call runs igor's worker (findhub-helper/worker.py)
// on GoogleFindMyTools (GPL-3.0; downloaded when it's connected, see install.ts), with the Python venv and
// Google credentials kept in ~/.igor/connectors/findhub (runtime/, credentials.json). 90 s deadline
// per call. Signing in happens in a Chrome window of its own on igor's Mac, in a folder of its own until it works.
import fs from 'node:fs'
import path from 'node:path'
import { paths } from '@server/config'
import { broken, builtin, connectorDir, errMsg, fail, json, ready, readLinked, signedOut, type NativeTool } from '@server/connectors/common'
import { download, realRunner } from '@server/connectors/install'
import { childEnv, run } from '@server/connectors/proc'
import type { ConnectFlow } from '@server/flow'
import { logger } from '@server/log'
import { apps } from '@server/open-browser'
import { ownerName } from '@server/owner'
import icon from './icon.svg' with { type: 'text' }
import manifest from './igor.json'
import { FIND_MY_TOOLS, findHubPlan, findHubRuntime, findPython, installFindHub, type FindHubLayout } from './install'

const log = logger('connectors')
const ID = 'findhub'
const HELPER = path.join(paths.repo, 'plugins/findhub/findhub-helper')
const WORKER = path.join(HELPER, 'worker.py')
const layout = (): FindHubLayout => ({ dir: connectorDir(ID), requirements: path.join(HELPER, 'requirements.txt') })

/** the Mac's own Python, as an object so that tests can be one */
export const mac = { python: () => findPython(realRunner).catch(() => null) }

/** one download at a time, for connecting and a first call that finds the source missing; what the one before got isn't fetched again */
let installing: Promise<void> | null = null
async function install(signal?: AbortSignal, only?: 'source'): Promise<void> {
  while (installing) await installing.catch(() => {})
  installing = installFindHub(layout(), { run: realRunner, download, python: () => findPython(realRunner), signal, only }).finally(() => {
    installing = null
  })
  return installing
}

/** Google doesn't take the sign-in any more */
let refused = false

type Mode = 'list' | 'locate' | 'ring' | 'stop' | 'login'

async function invoke(mode: Mode, o: { signal: AbortSignal; deviceId?: string; activity?(what: string): void; state?: string }) {
  const { signal, deviceId, state = connectorDir(ID) } = o
  let rt = findHubRuntime(layout())
  const python = rt.python
  if (!python) throw new Error(`Find Hub's helper isn't there. Ask ${ownerName()} to connect it again on the Find Hub page in igor.`)
  if (!rt.source) {
    // the venv is there but the pinned GoogleFindMyTools source is missing or outdated: fetch it now
    o.activity?.(`Downloading ${FIND_MY_TOOLS.name}`)
    await install(signal, 'source')
    rt = findHubRuntime(layout())
    if (!rt.source) throw new Error("Find Hub's helper couldn't be downloaded. Try again later.")
  }
  let out
  try {
    out = await run(python, ['-I', '-B', WORKER, state, mode, ...(deviceId ? [deviceId] : [])], {
      // it gives up by itself a little earlier
      timeoutMs: mode === 'login' ? 530_000 : 90_000,
      signal,
      env: childEnv({ FINDHUB_SOURCE: rt.source }),
      cwd: connectorDir(ID),
      maxBytes: 1_000_000,
    })
  } catch (e) {
    throw new Error(`Find Hub didn't finish: ${errMsg(e)}`)
  }
  let r
  try {
    r = JSON.parse(out.stdout.trim().split('\n').pop() ?? '')
  } catch {
    throw new Error('Find Hub returned nothing usable. Try again later.')
  }
  if (!o.state && (r.signedOut || !r.error)) refused = !!r.signedOut
  if (r.signedOut) throw new Error(`Find Hub is signed out of Google. Ask ${ownerName()} to sign in again on the Find Hub page in igor.`)
  if (r.error) throw new Error(String(r.error))
  return r
}

function tool(name: string, mode: Exclude<Mode, 'login'>, description: string): NativeTool {
  return {
    name,
    description,
    inputSchema:
      mode === 'list'
        ? { type: 'object', properties: {}, additionalProperties: false }
        : { type: 'object', properties: { deviceId: { type: 'string', description: 'from findhub_list_devices' } }, required: ['deviceId'], additionalProperties: false },
    async run(args, ctx) {
      try {
        if (mode !== 'list' && (typeof args?.deviceId !== 'string' || !args.deviceId)) return fail('Pass deviceId from findhub_list_devices.')
        ctx.activity(mode === 'locate' ? 'Asking Find Hub where it is' : mode === 'list' ? 'Listing trackers' : 'Contacting Find Hub')
        return json(await invoke(mode, { deviceId: args?.deviceId, signal: ctx.signal, activity: (what) => ctx.activity(what) }))
      } catch (e) {
        return fail(errMsg(e))
      }
    },
  }
}

const findhubTools = (): NativeTool[] => [
  tool('list_devices', 'list', `List the Find Hub trackers (tags) on ${ownerName()}'s Google account, with ids. If two names could match, ask which one.`),
  tool(
    'locate_device',
    'locate',
    'Last reported locations of a tracker: when and where a nearby phone saw it, accuracy and a map link. Not live GPS; no location means unknown. Takes up to a minute.',
  ),
  tool(
    'ring_device',
    'ring',
    `Make a tracker play a sound (only when ${ownerName()} wants it). Needs an Android phone on the same account nearby; "requested" means the command went out, not that it rang.`,
  ),
  tool('stop_ringing', 'stop', 'Stop a tracker sound.'),
]

const credentials = (state = connectorDir(ID)) => path.join(state, 'credentials.json')

/** what Google gave it so far */
function keys(state?: string): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(credentials(state), 'utf8'))
  } catch {
    return {}
  }
}

/** whose Google account it has the keys of, or null */
function signedIn(state?: string): { name: string | null } | null {
  const c = keys(state)
  return c.aas_token && c.owner_key ? { name: typeof c.username === 'string' && c.username ? c.username : null } : null
}

const CHROME = { id: 'com.google.Chrome', file: 'Google Chrome' }
const SIGNING_IN = 'signing-in-'

async function connect(flow: ConnectFlow) {
  const plan = findHubPlan(findHubRuntime(layout()))
  if (plan.venv) await flow.until({ title: 'Get Python', action: { label: 'Get Python', url: 'https://www.python.org/downloads/' } }, async () => !!(await mac.python()))
  if (plan.source || plan.venv) {
    flow.working('Getting Find Hub’s helper')
    await install(flow.signal).catch((e) => {
      log.warn(`findhub: ${errMsg(e)}`)
      // without what pip or tar had to say
      throw new Error(errMsg(e).replace(/ didn't work: .*/s, ' didn’t work. Try again later.'))
    })
  }
  const is = (account: string | null, trackers: number) => ({ account, extra: `${trackers} ${trackers === 1 ? 'tracker' : 'trackers'}` })
  // only the helper was missing, or it was signed in before: nobody has to do that again for nothing
  const before = signedIn()
  if (before && !refused && (plan.source || plan.venv || !readLinked(ID))) {
    flow.working('Checking')
    const r = await invoke('list', { signal: flow.signal }).catch((e) => log.info(`findhub: the sign-in it had doesn’t do: ${errMsg(e)}`))
    if (r) return is(before.name, r.devices.length)
  }
  await flow.until({ title: 'Get Google Chrome', action: { label: 'Get Chrome', url: 'https://www.google.com/chrome/' } }, () => apps.installed(CHROME))
  const r = await signIn(flow)
  return is(signedIn()!.name, r.deviceCount)
}

/** In a window that the worker opens; the sign-in there was stays until this one works. */
async function signIn(flow: ConnectFlow) {
  const dir = connectorDir(ID)
  // of an igor that crashed
  for (const name of fs.readdirSync(dir)) if (name.startsWith(SIGNING_IN)) fs.rmSync(path.join(dir, name), { recursive: true, force: true })
  const state = fs.mkdtempSync(path.join(dir, SIGNING_IN))
  let over = false
  const login = invoke('login', { signal: flow.signal, state }).finally(() => (over = true))
  try {
    login.catch(() => {})
    await flow.until({ title: 'Sign in to Google', detail: 'In the Chrome window on your Mac.' }, () => over || !!keys(state).aas_token)
    // the trackers' places are encrypted, and it only gives the key to who knows the phone's screen lock
    await flow.until({ title: 'Now once more', detail: 'Google asks again, and for your phone’s screen lock.' }, () => over)
    const r = await login.catch((e) => {
      log.warn(`findhub: signing in: ${errMsg(e)}`)
      throw new Error('The sign-in didn’t finish. Try again.')
    })
    fs.renameSync(credentials(state), credentials())
    return r
  } finally {
    await login.catch(() => {})
    fs.rmSync(state, { recursive: true, force: true })
  }
}

export const findhub = builtin(manifest, icon, {
  connect,
  async disconnect() {
    fs.rmSync(credentials(), { force: true })
  },
  reset() {
    refused = false
  },
  async health() {
    if (!signedIn() || refused) return signedOut('Signed out of Google.')
    if (!fs.existsSync(WORKER)) return broken('A part of igor is missing. Install igor again.')
    if (!findHubRuntime(layout()).python) return signedOut('Find Hub’s helper is missing.', 'Get it')
    return ready
  },
  async deepCheck() {
    const now = await findhub.health()
    if (now.state !== 'ready') return now
    try {
      await invoke('list', { signal: AbortSignal.timeout(60_000) })
      return ready
    } catch (e) {
      log.info(`findhub: ${errMsg(e)}`)
      return refused ? signedOut('Signed out of Google.') : broken('Can’t reach Find Hub right now.')
    }
  },
  native: { tools: findhubTools },
})
