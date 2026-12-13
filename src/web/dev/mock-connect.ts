// The mock's accounts: what connecting each app, Matrix and the providers looks like, with the real step engine and nobody
// behind it. Names that go wrong on purpose: a password or code "wrong" is refused, a Matrix name with "used" has keys.
import type { Context } from 'hono'
import { Flow, FlowStopped, type ConnectFlow } from '../../server/flow'
import type { BrainLogin } from '../../shared/api'
import { asMatrixId, MATRIX_ID } from '../../shared/matrix-id'
import type { BrainAccount, BrainId, ConnectorLink, FlowStep } from '../../shared/types'

const ME = 'sam@proton.me'

/** who is connected */
export const LINKS: Record<string, Partial<Pick<ConnectorLink, 'via' | 'account' | 'extra'>>> = {
  email: { account: 'sam@example.com', extra: 'Example Mail' },
  mail: { account: ME },
  calendar: { account: ME, extra: '3 calendars' },
  beeper: { account: 'sam@example.com', extra: 'WhatsApp, Signal and Telegram' },
  drive: { account: ME },
  pass: { account: ME },
  bank: { account: 'Example Bank, Other Bank', extra: 'until 18 December' },
  findhub: { account: 'sam@example.com' },
  weather: { account: 'Lisbon, Portugal' },
  tides: { via: 'Tides', account: 'Porto' },
  rides: { via: 'Rides', account: 'sam@example.com' },
}

function makeFlows(speed: number) {
  const pause = (ms: number, signal: AbortSignal) =>
    new Promise<void>((ok, no) => {
      const t = setTimeout(ok, ms * speed)
      signal.addEventListener('abort', () => (clearTimeout(t), no(new FlowStopped())), { once: true })
    })
  const get = async (f: ConnectFlow, title: string) => {
    for (let i = 0; i <= 20; i++) {
      f.working(title, i / 20)
      await pause(120, f.signal)
    }
  }
  const page = async (f: ConnectFlow, title: string, label: string, url: string) => {
    f.you({ title, action: { label, url } })
    await pause(6_000, f.signal)
    f.working('Checking')
    await pause(900, f.signal)
  }

  const apps: Record<string, (f: ConnectFlow) => Promise<void>> = {
    async mail(f) {
      let open = false
      await f.until({ title: 'Open Proton Mail Bridge', action: { label: 'Open Bridge', run: async () => (open = true) } }, () => open)
      let error: string | undefined
      let user = ''
      for (;;) {
        const a = await f.ask({
          title: 'Connect your mailbox',
          detail: 'Copy them from Bridge: your account, Mailbox details.',
          action: { label: 'Open Bridge', run: async () => {} },
          fields: [
            { key: 'user', label: 'Username', kind: 'text', value: user },
            { key: 'password', label: 'Password', kind: 'secret', help: 'The one Bridge shows, not your Proton password.' },
          ],
          error,
        })
        await pause(900, f.signal)
        if (a.password !== 'wrong') return
        user = a.user!
        error = 'Bridge didn’t accept that. Copy the password again.'
      }
    },
    async calendar(f) {
      await get(f, 'Getting proton-cal')
      let error: string | undefined
      let user = ''
      for (;;) {
        const a = await f.ask({
          title: 'Sign in to Proton',
          detail: 'Your password isn’t saved.',
          fields: [
            { key: 'user', label: 'Email or username', kind: 'text', value: user },
            { key: 'password', label: 'Password', kind: 'secret' },
          ],
          error,
        })
        await pause(900, f.signal)
        if (a.password !== 'wrong') break
        user = a.user!
        error = 'That email or password isn’t right.'
      }
      await f.ask({ title: 'Code from your authenticator app', fields: [{ key: 'code', label: 'Code', kind: 'code' }] })
      await pause(900, f.signal)
    },
    async beeper(f) {
      f.you({ title: 'Say yes in Beeper', detail: 'On your Mac. Pick Never for “Expires in”.', action: { label: 'Show Beeper', run: async () => {} } })
      await pause(6_000, f.signal)
    },
    async drive(f) {
      await get(f, 'Getting Proton’s Drive app')
      await page(f, 'Sign in to Proton', 'Open Proton', 'https://account.proton.me/')
    },
    async pass(f) {
      await get(f, 'Getting Proton Pass ready')
      await page(f, 'Sign in to Proton', 'Open Proton', 'https://account.proton.me/')
    },
    async email(f) {
      let error: string | undefined
      let address = ''
      for (;;) {
        const a = await f.ask({
          title: 'What’s your email address?',
          fields: [{ key: 'address', label: 'Email address', kind: 'text', value: address, placeholder: 'you@example.com' }],
          error,
        })
        address = a.address!
        await pause(600, f.signal)
        if (address.includes('@')) break
        error = 'That isn’t a whole address.'
      }
      error = undefined
      for (;;) {
        const a = await f.ask({
          title: 'Sign in to Example Mail',
          action: { label: 'Get one', url: 'https://example.com/app-passwords' },
          fields: [{ key: 'password', label: 'App password', kind: 'secret', help: 'One made just for igor, not your usual password.' }],
          choices: [{ id: 'servers', label: 'Other servers' }],
          error,
        })
        if (a.choice)
          await f.ask({
            title: 'Where’s your mail?',
            fields: [
              { key: 'imap', label: 'Incoming mail (IMAP)', kind: 'text', value: 'imap.example.com' },
              { key: 'smtp', label: 'Outgoing mail (SMTP)', kind: 'text', value: 'smtp.example.com' },
            ],
          })
        await pause(900, f.signal)
        if (a.choice) continue
        if (a.password !== 'wrong') return
        error = 'Example Mail didn’t accept that. Copy the app password again.'
      }
    },
    // once there are some
    async banks(f) {
      const { choice } = await f.ask({
        title: 'Your banks',
        choices: [
          { id: 'renew', label: 'Renew Example Bank' },
          { id: 'add', label: 'Add a bank' },
          { id: 'renewOther', label: 'Renew Other Bank' },
          { id: 'remove', label: 'Remove a bank' },
        ],
      })
      if (choice === 'add') return apps.bank!(f)
      if (choice === 'remove') await f.ask({ title: 'Remove a bank', choices: ['Example Bank', 'Other Bank', 'Back'].map((b) => ({ id: b, label: b })) })
      f.working('Connecting')
      await pause(900, f.signal)
    },
    async bank(f) {
      await f.ask({
        title: 'The key of your application',
        detail: 'Register one for production at Enable Banking, with the redirect URL https://localhost:8766/callback',
        action: { label: 'Open Enable Banking', url: 'https://example.com/applications' },
        fields: [{ key: 'key', label: 'Key file', kind: 'file', placeholder: '….pem' }],
      })
      f.working('Checking your application')
      await pause(900, f.signal)
      await f.ask({ title: 'Where is your bank?', choices: ['Finland', 'Portugal', 'Spain'].map((c) => ({ id: c, label: c })) })
      const { choice } = await f.ask({ title: 'Your bank', choices: Array.from({ length: 60 }, (_, i) => ({ id: String(i), label: i ? `Example Bank ${i + 1}` : 'Example Bank' })) })
      await f.ask({
        title: `Sign in to Example Bank${choice === '0' ? '' : ` ${Number(choice) + 1}`}`,
        detail: 'The last page won’t load. That’s fine: paste its address here.',
        action: { label: 'Open the sign-in', url: 'https://example.com/bank' },
        fields: [{ key: 'address', label: 'The address it ended on', kind: 'text', placeholder: 'https://localhost:8766/callback…' }],
      })
      await pause(900, f.signal)
    },
    // one that doesn't work
    async findhub(f) {
      f.working('Checking')
      await pause(1_500, f.signal)
      throw new Error('Google didn’t let Find Hub in. Try again later.')
    },
  }

  Object.assign(apps, {
    async weather(f) {
      let error: string | undefined
      for (;;) {
        const { place } = await f.ask({ title: 'Where’s home?', fields: [{ key: 'place', label: 'City', kind: 'text', placeholder: 'Lisbon' }], error })
        await pause(500, f.signal)
        if (place === 'wrong') {
          error = 'No place is called that.'
          continue
        }
        const { choice } = await f.ask({
          title: `Which ${place}?`,
          choices: [...['Portugal', 'Ohio, United States', 'Maine, United States'].map((at) => ({ id: at, label: `${place}, ${at}` })), { id: 'again', label: 'Another place' }],
        })
        if (choice !== 'again') return
        error = undefined
      }
    },
    async tides(f) {
      // a file, and more to choose from than fits
      await f.ask({
        title: 'Your key file',
        detail: 'From your account, under API keys.',
        fields: [{ key: 'key', label: 'Key', kind: 'file' }],
        action: { label: 'Open Tides', url: 'https://example.com/keys' },
      })
      await pause(600, f.signal)
      await f.ask({ title: 'Which coast?', choices: Array.from({ length: 40 }, (_, i) => ({ id: String(i), label: `${['North', 'South', 'East', 'West'][i % 4]} coast ${i + 1}` })) })
    },
    // the first code isn't typed in time
    async github(f) {
      for (const [code, ms] of [
        ['WDJB-MJHT', 15_000],
        ['KXRN-PQZV', 10_000],
      ] as const) {
        f.you({ title: 'Sign in to GitHub', code, action: { label: 'Open GitHub', url: 'https://github.com/login/device' } })
        await pause(ms, f.signal)
      }
      f.working('Signing in')
      await pause(900, f.signal)
    },
  } satisfies typeof apps)

  /** on the service's own page */
  const signIn = (f: ConnectFlow) => page(f, 'Sign in to go on', 'Open the sign-in page', 'https://example.com/')

  /** the new account's ID */
  async function matrix(f: ConnectFlow, owner: string | null, saveOwner: (id: string) => void, name: string | undefined): Promise<string> {
    let error: string | undefined
    while (!owner) {
      const a = await f.ask({
        title: 'Your Matrix ID',
        detail: `${name ?? 'Your assistant'} writes to you there.`,
        fields: [{ key: 'id', label: 'Matrix ID', kind: 'text', placeholder: '@you:matrix.org' }],
        choices: [{ id: 'none', label: 'I don’t have one' }],
        error,
      })
      if (a.choice) {
        await f.ask({
          title: 'Get a Matrix app',
          detail: 'Make an account in it, then come back.',
          action: { label: 'Get Element', url: 'https://element.io/download' },
          choices: [{ id: 'done', label: 'I have one now' }],
        })
        error = undefined
      } else if (MATRIX_ID.test(asMatrixId(a.id ?? ''))) owner = asMatrixId(a.id ?? '')
      else error = 'It looks like @name:server.com'
    }
    saveOwner(owner)
    const { choice } = await f.ask({
      title: `An account for ${name ?? 'your assistant'}`,
      detail: 'They write to you from their own account.',
      choices: [
        { id: 'new', label: 'Make one on matrix.org' },
        { id: 'have', label: 'I have one' },
      ],
    })
    let id = '@my-helper:matrix.org'
    if (choice === 'new') {
      f.you({ title: 'Make the account', action: { label: 'Open matrix.org', url: 'https://account.matrix.org/register' } })
      await pause(6_000, f.signal)
    } else {
      id = (
        await f.ask({
          title: 'Its Matrix ID',
          detail: `Only ${name ?? 'your assistant'} uses it: its name, picture and chats are replaced.`,
          fields: [{ key: 'id', label: 'Matrix ID', kind: 'text', placeholder: '@helper:matrix.org' }],
        })
      ).id!
      // it comes back from that page by itself, or they'd rather type a password
      const password = f.ask({
        title: 'Sign in on matrix.org',
        detail: id,
        action: { label: 'Open matrix.org', url: 'https://account.matrix.org/login' },
        choices: [{ id: 'password', label: 'Use a password instead' }],
      })
      if (await Promise.race([password, pause(6_000, f.signal)])) await f.ask({ title: 'Its password', detail: id, fields: [{ key: 'password', label: 'Password', kind: 'secret' }] })
    }
    if (id.includes('used'))
      await f.ask({
        title: 'This account was used before',
        detail: 'Enter its recovery key.',
        fields: [{ key: 'key', label: 'Recovery key', kind: 'secret' }],
        choices: [{ id: 'none', label: 'I don’t have it' }],
      })
    f.working('Setting up encryption')
    await pause(1_800, f.signal)
    return id
  }

  async function matrixAgain(f: ConnectFlow) {
    await page(f, 'Sign in as your assistant', 'Open matrix.org', 'https://account.matrix.org/login')
  }

  return { apps, signIn, matrix, matrixAgain }
}

export const ACCOUNTS: Record<BrainId, BrainAccount> = {
  claude: { kind: 'subscription', label: 'sam@example.com', plan: 'Max', endsAt: null },
  chatgpt: { kind: 'subscription', label: 'sam@example.com', plan: null, endsAt: null },
}

const PAGE: Record<BrainId, string> = { claude: 'https://claude.ai/', chatgpt: 'https://chatgpt.com/' }

/** `returns`: false for another device (/__mock/elsewhere/on makes every browser one) */
export const newLogin = (id: BrainId, returns: boolean): BrainLogin => ({ url: PAGE[id], returns, state: 'waiting', error: null, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() })

export const flows = makeFlows(Number(process.env.MOCK_SPEED ?? 1))
/** what's being connected: connector ids, and 'matrix' */
export const running = new Map<string, Flow>()

/** run one, shown as it goes; `show` gets its steps */
export function begin(key: string, what: string, show: (step: FlowStep | null) => void, work: (f: Flow) => Promise<void>) {
  const was = running.get(key)
  if (was?.step && was.step.kind !== 'failed') return
  const f: Flow = new Flow(was?.last ?? 0, () => running.get(key) === f && show(f.step), '', 400)
  running.set(key, f)
  f.working(`Connecting ${what}`)
  void work(f)
    .then(() => {
      if (running.get(key) !== f) return
      running.delete(key)
      show(null)
    })
    .catch((e) => e instanceof FlowStopped || f.fail(e))
}
export const stop = (key: string) => {
  running.get(key)?.stop()
  return running.delete(key)
}

/** an answer to a step: which one, and what */
export const answerSchema = async (c: Context) => (await c.req.json()) as { n: number; values: Record<string, string> }
