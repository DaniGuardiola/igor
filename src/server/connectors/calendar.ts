// Proton Calendar through the unofficial `proton-cal` CLI's built-in MCP server (stdio).
// proton-cal: https://github.com/cheeseandcereal/proton-cal
import fs from 'node:fs'
import path from 'node:path'
import { HOME } from '../config'
import { expandHome, needsSetup, readValues, ready, terminalSteps, type ConnectorDef } from './common'
import { childEnv, resolveBin } from './proc'
import { ownerTimezone } from '../owner'

const ID = 'calendar'
const NOT_INSTALLED = "Proton Calendar needs a program called proton-cal, which isn't here."
const STEPS = terminalSteps({ program: 'proton-cal', from: 'https://github.com/cheeseandcereal/proton-cal', login: 'proton-cal login' })

function setup() {
  const v = readValues(ID) ?? {}
  const bin = resolveBin(expandHome(v.executable?.trim() || 'proton-cal'))
  const sessionDir = expandHome(v.sessionDirectory?.trim() || '')
  return { bin, sessionDir }
}

const sessionFile = (dir: string) => path.join(dir || path.join(HOME, 'Library/Application Support/proton-cal'), 'session.json')

export const calendar: ConnectorDef = {
  id: ID,
  name: 'Proton Calendar',
  description: 'Your Proton calendars. For advanced users: it works through proton-cal, a program for the Terminal that isn’t from Proton.',
  icon: 'calendar',
  capabilities: ['See calendars and events', 'Create, move and edit events', 'Delete events (asks first)'],
  async health() {
    const { bin, sessionDir } = setup()
    if (!bin) return needsSetup(NOT_INSTALLED)
    if (!fs.existsSync(sessionFile(sessionDir))) return needsSetup('Proton Calendar is signed out.')
    return ready
  },
  settings: [
    { key: 'executable', label: 'proton-cal program', kind: 'text', placeholder: 'proton-cal', help: 'Leave empty to find it in the usual places (like ~/.local/bin).' },
    {
      key: 'sessionDirectory',
      label: 'Sign-in folder',
      kind: 'text',
      placeholder: '~/Library/Application Support/proton-cal',
      help: 'Where proton-cal keeps its sign-in. Leave empty for the usual place.',
    },
  ],
  setupHint: STEPS,
  mcp: {
    launch() {
      const { bin, sessionDir } = setup()
      if (!bin) throw new Error(NOT_INSTALLED)
      return { transport: 'stdio', command: bin, args: ['mcp'], env: childEnv(sessionDir ? { PROTON_CAL_CONFIG_DIR: sessionDir } : {}) }
    },
    timeoutMs: 120_000,
    effects: {
      list_calendars: 'read',
      get_calendar: 'read',
      list_events: 'read',
      get_event: 'read',
      create_event: 'write',
      update_event: 'write',
      create_calendar: 'write',
      update_calendar: 'write',
      delete_event: 'destructive',
    },
    hide: ['delete_calendar'],
    descriptions: {
      list_events: (d) =>
        `For what's on, e.g. one day: {"from":"<YYYY-MM-DD>","days":1,"all_calendars":true,"tz":"${ownerTimezone()}"}. Without all_calendars only the default calendar is read. Leave cancelled events out of what you report. ${d}`,
      create_event: (d) =>
        `Check list_events first so you don't make a duplicate, then e.g. {"summary":"<title>","start":"<YYYY-MM-DD HH:MM>","end":"<YYYY-MM-DD HH:MM>","tz":"${ownerTimezone()}"}. Naming someone doesn't invite them (invitations aren't supported). For a reminder use either an igor schedule or a calendar alert, not both. ${d}`,
      update_event: (d) => `For a repeating event, be clear whether the change is for one occurrence or the whole series. ${d}`,
    },
    describe: {
      delete_event: (a) => `Delete calendar event ${a?.event_id ?? ''}${a?.occurrence ? ` (occurrence ${a.occurrence})` : ' (whole series if recurring)'}`,
    },
  },
}
