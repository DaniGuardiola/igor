// Proton Mail through Proton Mail Bridge (IMAP and SMTP on this Mac; bridge.ts finds it). What can be done with it is in
// box.ts. Bridge stores sent copies.
import type { ConnectFlow } from '@server/flow'
import { logger } from '@server/log'
import { getThrough, openApp } from '@server/connectors/app-steps'
import { broken, builtin, closed, errMsg, portOpen, readValues, ready, signedOut, type Health } from '@server/connectors/common'
import { hangUp, imapClient, isRefusal, mailbox, Trouble, type Account, type Login, type Place } from './box'
import { BRIDGE, findBridge, HOST, type Missing } from './bridge'
import icon from './icon.svg' with { type: 'text' }
import manifest from './igor.json'

const log = logger('mail')
const ID = 'mail'

function account(): Account | null {
  const v = readValues(ID)
  // the password is the one Bridge made up for mail apps
  return v?.user && v.password ? { address: v.user, user: v.user, password: v.password } : null
}

// ── getting into Bridge ────────────────────────────────────────────────────────────────────────
const IN_THE_WAY: Record<Missing, Health> = {
  absent: signedOut('Proton Mail Bridge isn’t on your Mac any more.', 'Fix it'),
  closed: closed('Proton Mail Bridge is closed.', 'Open Bridge'),
  offline: broken('Proton Mail Bridge is offline. Check your Mac’s internet.'),
}
const REFUSED = signedOut('Proton Mail Bridge doesn’t accept igor’s login any more.', 'Fix it')
const SILENT = broken('Proton Mail Bridge isn’t answering.')

function healthAfter(e: unknown): Health {
  if (e instanceof Trouble) return e.health
  log.warn(`checking failed: ${errMsg(e)}`)
  return SILENT
}

/** where Bridge was the last time. Its ports and certificate can change: whenever it isn't there, igor looks again. */
let place: Place | null = null

async function bridgePlace(): Promise<Place> {
  if (place) return place
  const now = await findBridge()
  if (typeof now === 'string') throw new Trouble(IN_THE_WAY[now])
  return (place = now)
}

async function atBridge<T>(enter: (at: Place) => Promise<T>): Promise<T> {
  for (;;) {
    const known = place !== null
    const at = await bridgePlace()
    try {
      return await enter(at)
    } catch (e) {
      // Bridge says the same to a wrong password, a wrong address and while it's signed out or still unlocking
      if (isRefusal(e)) throw e
      log.debug(`no way into Bridge: ${errMsg(e)}`)
      if (place === at) place = null
      if (!known) throw new Trouble(SILENT)
    }
  }
}

// Bridge shows the owner each wrong login: no `forgiveAfter`
const box = mailbox({
  id: ID,
  name: () => 'Proton Mail',
  account,
  enter: atBridge,
  refused: () => REFUSED,
  roots: { folders: 'Folders/', labels: 'Labels/' },
})

const deepCheck = () => box.check().catch(healthAfter)

async function health(): Promise<Health> {
  if (box.refused()) return deepCheck()
  try {
    if (place && !(await portOpen(HOST, place.imap.port))) place = null
    await bridgePlace()
    return ready
  } catch (e) {
    return healthAfter(e)
  }
}

// ── connecting it ──────────────────────────────────────────────────────────────────────────────
const open = () => openApp(BRIDGE, 'Proton Mail Bridge')
const openBridge = { label: 'Open Bridge', run: open }

async function accepted(at: Place, a: Login): Promise<boolean> {
  try {
    await hangUp(await imapClient(at, a))
    return true
  } catch (e) {
    if (isRefusal(e)) return false
    log.warn(`connecting: ${errMsg(e)}`)
    throw new Error(SILENT.detail!)
  }
}

async function connect(flow: ConnectFlow) {
  const before = account()
  const bridge = () =>
    getThrough<Missing, Place>(flow, findBridge, {
      absent: { title: 'Get Proton Mail Bridge', detail: 'It comes with Proton’s paid plans.', action: { label: 'Get Bridge', url: 'https://proton.me/mail/bridge' } },
      closed: { title: 'Open Proton Mail Bridge', action: openBridge },
      // also for the moment it takes to start
      offline: { title: 'Waiting for Bridge', detail: 'It needs internet on your Mac.' },
    })
  const first = await bridge()
  // what igor has may be right again: the owner had only signed out of Bridge, say
  if (before && box.refused() && (await accepted(first, before))) return { account: before.user }
  let user = before?.user ?? ''
  let error: string | undefined
  for (;;) {
    const v = await flow.ask({
      title: 'Connect your mailbox',
      detail: 'Copy them from Bridge: your account, Mailbox details.',
      action: openBridge,
      error,
      fields: [
        { key: 'user', label: 'Username', kind: 'text', value: user },
        { key: 'password', label: 'Password', kind: 'secret', help: 'The one Bridge shows, not your Proton password.' },
      ],
    })
    user = v.user
    const password = v.password.trim()
    if (!user || !password) error = 'It needs both.'
    else if (await accepted(await bridge(), { user, password })) {
      // another mailbox: new mail counts from now
      if (user !== before?.user) box.fromNow()
      return { account: user, values: { user, password } }
    } else error = 'Bridge didn’t accept that. Are you signed in there?'
  }
}

export const mail = builtin(manifest, icon, {
  health,
  deepCheck,
  connect,
  open,
  async disconnect() {
    box.fromNow()
  },
  native: { tools: box.tools, stop: box.stop },
  events: box.events,
  reset: box.reset,
})
