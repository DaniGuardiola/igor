// Google Find Hub trackers (unofficial): each call runs igor's worker (findhub-helper/worker.py)
// on GoogleFindMyTools (GPL-3.0; downloaded by Set up, see install.ts), with the Python venv and
// Google credentials kept in ~/.igor/connectors/findhub (runtime/, credentials.json). 90 s deadline
// per call.
import fs from 'node:fs'
import path from 'node:path'
import { paths } from '../config'
import type { ToolContext } from '../tools/types'
import { broken, connectorDir, errMsg, fail, json, needsSetup, ready, type ConnectorDef, type NativeTool } from './common'
import { download, FIND_MY_TOOLS, findHubInstalled, findHubRuntime, findPython, installFindHub, realRunner, type FindHubLayout, type Progress } from './install'
import { childEnv, run } from './proc'
import { ownerName } from '../owner'

const ID = 'findhub'
const HELPER = path.join(paths.helpers, 'findhub-helper')
const WORKER = path.join(HELPER, 'worker.py')
const layout = (): FindHubLayout => ({ dir: connectorDir(ID), requirements: path.join(HELPER, 'requirements.txt') })

/** one download at a time, shared by Set up and a first call that finds the source missing */
let installing: Promise<void> | null = null
function install(progress: Progress, signal?: AbortSignal, only?: 'source'): Promise<void> {
  installing ??= installFindHub(layout(), { run: realRunner, download, python: () => findPython(realRunner), progress, signal, only }).finally(() => {
    installing = null
  })
  return installing
}

async function invoke(mode: 'list' | 'locate' | 'ring' | 'stop', deviceId: string | undefined, ctx: ToolContext) {
  let rt = findHubRuntime(layout())
  const python = rt.python
  if (!python) throw new Error("Find Hub isn't set up on this Mac yet: press Set up on its connector page.")
  if (!rt.source) {
    // the venv is there but the pinned GoogleFindMyTools source is missing or outdated: fetch it now
    ctx.activity(`Downloading ${FIND_MY_TOOLS.name}`)
    await install(() => {}, ctx.signal, 'source')
    rt = findHubRuntime(layout())
    if (!rt.source) throw new Error("Find Hub's helper couldn't be downloaded. Try Set up on its connector page.")
  }
  let r
  try {
    r = await run(python, ['-I', '-B', WORKER, connectorDir(ID), mode, ...(deviceId ? [deviceId] : [])], {
      timeoutMs: 90_000,
      signal: ctx.signal,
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
        const r = await invoke(mode, args?.deviceId, ctx)
        return r?.error ? fail(String(r.error).replace('Settings → Tools & services → Find Hub', 'igor')) : json(r)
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

export const findhub: ConnectorDef = {
  id: ID,
  name: 'Find Hub',
  description: 'Your Google Find Hub tracker tags (unofficial).',
  icon: 'map-pin',
  capabilities: ['List trackers', 'See where a tracker was last seen', 'Ring a tracker'],
  installed: () => findHubInstalled(findHubRuntime(layout())),
  install: async (progress, signal) => install(progress, signal),
  connected: () => fs.existsSync(path.join(connectorDir(ID), 'credentials.json')),
  async health() {
    try {
      const creds = JSON.parse(fs.readFileSync(path.join(connectorDir(ID), 'credentials.json'), 'utf8'))
      if (!creds.aas_token || !creds.owner_key) return needsSetup('Find Hub is signed out of Google.')
    } catch {
      return needsSetup('Find Hub is signed out of Google (no credentials).')
    }
    if (!fs.existsSync(WORKER)) return broken('Find Hub worker is missing from the igor install.')
    return ready
  },
  native: { tools: findhubTools },
  setupHint: `Find Hub uses ${FIND_MY_TOOLS.name}, an open-source Find Hub client: Set up downloads it from its GitHub project, with its Python packages, into igor's connectors folder. It also needs a Google sign-in, which can't be done from igor yet.`,
}
