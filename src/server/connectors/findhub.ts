// Google Find Hub trackers (unofficial): each call runs igor's worker (findhub-helper/worker.py)
// on GoogleFindMyTools (GPL-3.0; downloaded when it's connected, see install.ts), with the Python venv and
// Google credentials kept in ~/.igor/connectors/findhub (runtime/, credentials.json). 90 s deadline
// per call.
import fs from 'node:fs'
import path from 'node:path'
import { paths } from '../config'
import { broken, connectorDir, errMsg, fail, json, needsSetup, ready, signedOut, type ConnectorDef, type NativeTool } from './common'
import { download, FIND_MY_TOOLS, findHubPlan, findHubRuntime, findPython, installFindHub, realRunner, type FindHubLayout } from './install'
import { childEnv, run } from './proc'
import { logger } from '../log'
import { ownerName } from '../owner'

const log = logger('connectors')
const ID = 'findhub'
const HELPER = path.join(paths.helpers, 'findhub-helper')
const WORKER = path.join(HELPER, 'worker.py')
const layout = (): FindHubLayout => ({ dir: connectorDir(ID), requirements: path.join(HELPER, 'requirements.txt') })

/** one download at a time, for connecting and a first call that finds the source missing; what the one before got isn't fetched again */
let installing: Promise<void> | null = null
async function install(signal?: AbortSignal, only?: 'source'): Promise<void> {
  while (installing) await installing.catch(() => {})
  installing = installFindHub(layout(), { run: realRunner, download, python: () => findPython(realRunner), signal, only }).finally(() => {
    installing = null
  })
  return installing
}

async function invoke(mode: 'list' | 'locate' | 'ring' | 'stop', deviceId: string | undefined, signal: AbortSignal, activity?: (what: string) => void) {
  let rt = findHubRuntime(layout())
  const python = rt.python
  if (!python) throw new Error(`Find Hub's helper isn't there. Ask ${ownerName()} to connect it again on the Find Hub page in igor.`)
  if (!rt.source) {
    // the venv is there but the pinned GoogleFindMyTools source is missing or outdated: fetch it now
    activity?.(`Downloading ${FIND_MY_TOOLS.name}`)
    await install(signal, 'source')
    rt = findHubRuntime(layout())
    if (!rt.source) throw new Error("Find Hub's helper couldn't be downloaded. Try again later.")
  }
  let r
  try {
    r = await run(python, ['-I', '-B', WORKER, connectorDir(ID), mode, ...(deviceId ? [deviceId] : [])], {
      timeoutMs: 90_000,
      signal,
      env: childEnv({ FINDHUB_SOURCE: rt.source }),
      cwd: connectorDir(ID),
      maxBytes: 1_000_000,
    })
  } catch (e) {
    throw new Error(`Find Hub didn't finish: ${errMsg(e)}`)
  }
  try {
    return JSON.parse(r.stdout.trim().split('\n').pop() ?? '')
  } catch {
    throw new Error('Find Hub returned nothing usable. Try again later.')
  }
}

function tool(name: string, mode: 'list' | 'locate' | 'ring' | 'stop', description: string, effect: NativeTool['effect']): NativeTool {
  return {
    name,
    description,
    effect,
    inputSchema:
      mode === 'list'
        ? { type: 'object', properties: {}, additionalProperties: false }
        : { type: 'object', properties: { deviceId: { type: 'string', description: 'from findhub_list_devices' } }, required: ['deviceId'], additionalProperties: false },
    describe: mode === 'ring' ? (a) => `Ring tracker ${a?.deviceId ?? ''}` : undefined,
    async run(args, ctx) {
      try {
        if (mode !== 'list' && (typeof args?.deviceId !== 'string' || !args.deviceId)) return fail('Pass deviceId from findhub_list_devices.')
        ctx.activity(mode === 'locate' ? 'Asking Find Hub where it is' : mode === 'list' ? 'Listing trackers' : 'Contacting Find Hub')
        const r = await invoke(mode, args?.deviceId, ctx.signal, (what) => ctx.activity(what))
        return r?.error ? fail(String(r.error)) : json(r)
      } catch (e) {
        return fail(errMsg(e))
      }
    },
  }
}

const findhubTools = (): NativeTool[] => [
  tool('list_devices', 'list', `List the Find Hub trackers (tags) on ${ownerName()}'s Google account, with ids. If two names could match, ask which one.`, 'read'),
  tool(
    'locate_device',
    'locate',
    'Last reported locations of a tracker: when and where a nearby phone saw it, accuracy and a map link. Not live GPS; no location means unknown. Takes up to a minute.',
    'read',
  ),
  tool(
    'ring_device',
    'ring',
    `Make a tracker play a sound (only when ${ownerName()} wants it). Needs an Android phone on the same account nearby; "requested" means the command went out, not that it rang.`,
    'write',
  ),
  tool('stop_ringing', 'stop', 'Stop a tracker sound.', 'write'),
]

const credentials = () => path.join(connectorDir(ID), 'credentials.json')

/** whose Google account it has the keys of, or null */
function signedIn(): { name: string | null } | null {
  try {
    const c = JSON.parse(fs.readFileSync(credentials(), 'utf8'))
    return c.aas_token && c.owner_key ? { name: typeof c.username === 'string' && c.username ? c.username : null } : null
  } catch {
    return null
  }
}

export const findhub: ConnectorDef = {
  id: ID,
  name: 'Find Hub',
  description: 'Your Google Find Hub tracker tags (unofficial).',
  icon: 'map-pin',
  capabilities: ['List trackers', 'See where a tracker was last seen', 'Ring a tracker'],
  via: `${FIND_MY_TOOLS.name} (unofficial)`,
  available: () => fs.existsSync(credentials()),
  async connect(flow) {
    const account = signedIn()
    if (!account) throw new Error('Find Hub isn’t signed in to Google, and igor can’t do that yet.')
    const plan = findHubPlan(findHubRuntime(layout()))
    if (plan.source || plan.venv) {
      flow.working('Getting Find Hub’s helper')
      await install(flow.signal).catch((e) => {
        log.warn(`findhub: ${errMsg(e)}`)
        // without what pip or tar had to say
        throw new Error(errMsg(e).replace(/ didn't work: .*/s, ' didn’t work. Try again later.'))
      })
    }
    flow.working('Checking')
    const r = await invoke('list', undefined, flow.signal)
    if (!Array.isArray(r?.devices)) throw new Error('Google didn’t let Find Hub in. Try again later.')
    return { account: account.name, extra: `${r.devices.length} ${r.devices.length === 1 ? 'tracker' : 'trackers'}` }
  },
  async health() {
    if (!signedIn()) return needsSetup('Signed out of Google.')
    if (!fs.existsSync(WORKER)) return broken('A part of igor is missing. Install igor again.')
    if (!findHubRuntime(layout()).python) return signedOut('Find Hub’s helper is missing.', 'Get it')
    return ready
  },
  native: { tools: findhubTools },
}
