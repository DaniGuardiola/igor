// Adding a Matrix account for an assistant, step by step (flow.ts): the owner's own ID, the assistant's account (made or
// signed in to on its server's page, which sends the browser back here), its encryption.
import { randomBytes } from 'node:crypto'
import type { MatrixSetup } from '@shared/api'
import { asMatrixId } from '@shared/matrix-id'
import type { MatrixAccount } from '@shared/types'
import { bus } from '../../bus'
import { Flow, FlowStopped, type ConnectFlow } from '../../flow'
import { logger } from '../../log'
import { MATRIX_ID, ownerMatrixId, patchOwnerProfile } from '../../owner'
import {
  chatCount,
  findServer,
  keepSession,
  logIn,
  logout,
  personExists,
  serverName,
  signInPage,
  signInWays,
  stillSignedIn,
  type AccountDeps,
  type Homeserver,
  type LoginResult,
  type NewAccount,
} from './accounts'
import { MatrixAccountError } from './errors'
import type { MatrixChannelConfig } from './store'

const log = logger('matrix')

/** The sign-in page sends the browser here, with a key after it. server.ts lets it in without igor's own: from another site it comes without the cookie. */
export const BACK_PATH = '/api/matrix/setup/back'
/** somebody who walked away */
const TOO_LONG_MS = 60 * 60_000

export interface SetupDeps extends AccountDeps {
  accounts(): MatrixAccount[]
  config(id: string): MatrixChannelConfig | null
  /** what the owner's Matrix ID probably is */
  guess(): Promise<string | null>
  /** store it, or give the account `instead` this session; its id */
  save(account: NewAccount, instead: string | null): Promise<string>
}

/** signed in, or an account that's there already */
type Got = { login: LoginResult; password: string | null } | { there: string }
interface Said {
  title: string
  detail?: string
}

export function createMatrixSetup(d: SetupDeps) {
  let flow: Flow | null = null
  /** step numbers never repeat, whatever was cancelled in between */
  let steps = 0
  let added: string | null = null
  let running: Promise<void> = Promise.resolve()
  /** the address the owner has igor open at: where the sign-in page comes back to */
  let home = ''
  /** the account to sign in to again, when it isn't about a new one */
  let which: string | undefined
  let coming: { key: string; take: (loginToken: string) => void } | null = null

  const changed = () => bus.publish({ type: 'agents.changed' })
  const now = (): MatrixSetup => ({ step: flow?.step ?? null, added: d.accounts().find((a) => a.id === added) ?? null })

  // ── the steps ──
  async function ownId(f: ConnectFlow) {
    let typed = ownerMatrixId() ? '' : await d.guess().catch(() => null)
    const help = typed ? 'From Beeper' : undefined
    let error: string | undefined
    while (!ownerMatrixId()) {
      const a = await f.ask({
        title: 'Your Matrix ID',
        detail: 'Your assistant writes to you there.',
        fields: [{ key: 'id', label: 'Matrix ID', kind: 'text', placeholder: '@you:matrix.org', ...(typed && { value: typed }), ...(!error && help && { help }) }],
        choices: [{ id: 'none', label: 'I don’t have one' }],
        error,
      })
      error = undefined
      if (a.choice) {
        await f.ask({
          title: 'Get a Matrix app',
          detail: 'Make an account in it, then come back.',
          action: { label: 'Get Element', url: 'https://element.io/download' },
          choices: [{ id: 'done', label: 'I have one now' }],
        })
        continue
      }
      typed = asMatrixId(a.id ?? '')
      if (!MATRIX_ID.test(typed)) error = 'It looks like @name:server.com'
      else if (d.accounts().some((x) => same(x.userId, typed!))) error = 'That’s your assistant’s. Enter your own.'
      else if (!(await personExists(typed, d.fetch))) error = 'Nobody has this ID. Check the spelling.'
      else {
        patchOwnerProfile({ matrixUserId: typed })
        bus.publish({ type: 'profile.changed' })
      }
    }
  }

  async function anAccount(f: ConnectFlow): Promise<Got> {
    let error: string | undefined
    for (;;) {
      const a = await f.ask({
        title: 'An account for your assistant',
        detail: 'It writes to you from its own account.',
        choices: [
          { id: 'make', label: 'Make one on matrix.org' },
          { id: 'have', label: 'I have one' },
        ],
        error,
      })
      error = undefined
      try {
        const got = a.choice === 'make' ? await makeOne(f) : await haveOne(f)
        if (got) return got
      } catch (e) {
        if (!(e instanceof MatrixAccountError)) throw e
        error = e.message
      }
    }
  }

  async function makeOne(f: ConnectFlow): Promise<Got> {
    const server = await findServer('matrix.org', d.fetch)
    if (!(await signInWays(server, d.fetch)).browser) throw new MatrixAccountError(`${server.name} doesn’t let igor sign in.`)
    // one account per email there, which it only says at the very end
    const taken = same(serverName(ownerMatrixId() ?? ''), server.name)
    return (await onItsPage(f, server, null, { title: 'Make the account', detail: taken ? 'It needs another email than yours.' : undefined }))!
  }

  /** null: they don't, after all */
  async function haveOne(f: ConnectFlow): Promise<Got | null> {
    let typed = ''
    let error: string | undefined
    for (;;) {
      const a = await f.ask({
        title: 'Its Matrix ID',
        detail: 'Only your assistant uses it: its name, picture and chats are replaced.',
        fields: [{ key: 'id', label: 'Matrix ID', kind: 'text', placeholder: '@helper:matrix.org', ...(typed && { value: typed }) }],
        choices: [{ id: 'none', label: 'I don’t have one' }],
        error,
      })
      if (a.choice) return null
      typed = asMatrixId(a.id ?? '')
      if (!MATRIX_ID.test(typed)) {
        error = 'It looks like @name:server.com'
        continue
      }
      const known = await about(typed)
      if (known && 'there' in known) return known
      if (known) {
        error = `${known.title}.`
        continue
      }
      try {
        return await signInTo(f, typed)
      } catch (e) {
        if (!(e instanceof MatrixAccountError)) throw e
        error = e.message
      }
    }
  }

  async function signInTo(f: ConnectFlow, userId: string): Promise<Got> {
    const server = await findServer(serverName(userId), d.fetch)
    const ways = await signInWays(server, d.fetch)
    if (!ways.browser && !ways.password) throw new MatrixAccountError(`${server.name} doesn’t let igor sign in.`)
    for (let page = ways.browser; ; page = !page) {
      const got = page ? await onItsPage(f, server, { userId, orPassword: ways.password }, { title: `Sign in on ${server.name}`, detail: userId }) : await withPassword(f, server, userId, ways.browser)
      if (got) return got
    }
  }

  /** `only`: the account it has to be. null: with its password instead. */
  async function onItsPage(f: ConnectFlow, server: Homeserver, only: { userId: string; orPassword: boolean } | null, first: Said): Promise<Got | null> {
    let say = first
    for (;;) {
      const key = randomBytes(24).toString('base64url')
      const back = new Promise<string>((resolve, reject) => {
        coming = { key, take: resolve }
        f.signal.addEventListener('abort', () => reject(new FlowStopped()), { once: true })
      })
      const step = { ...say, action: { label: `Open ${server.name}`, url: signInPage(server, `${home}${BACK_PATH}/${key}`, only ? 'login' : 'register') } }
      let loginToken: string | null
      try {
        if (only?.orPassword) loginToken = await Promise.race([back, f.ask({ ...step, choices: [{ id: 'password', label: 'Use a password instead' }] }).then(() => null)])
        else {
          back.catch(() => {}) // `you` throws when it was cancelled already
          f.you(step)
          loginToken = await back
        }
      } finally {
        coming = null
      }
      if (!loginToken) return null
      f.working('Signing in')
      let login: LoginResult
      try {
        login = await logIn(server, { loginToken }, d.fetch)
      } catch (e) {
        if (!(e instanceof MatrixAccountError)) throw e
        say = { title: 'That didn’t work', detail: e.message }
        continue
      }
      const other = only && !same(login.userId, only.userId)
      const known = only && !other ? null : await about(login.userId)
      if (!known && !other) return { login, password: null }
      await logout(server.base, login.token, d.fetch)
      if (known && 'there' in known && !only) return known
      if (known && 'title' in known) say = { title: known.title, detail: 'Choose another one on that page.' }
      else say = { title: `That was ${login.userId}`, detail: `Choose ${only!.userId} on that page.` }
    }
  }

  async function withPassword(f: ConnectFlow, server: Homeserver, userId: string, orPage: boolean): Promise<Got | null> {
    let error: string | undefined
    for (;;) {
      const a = await f.ask({
        title: 'Its password',
        detail: userId,
        fields: [{ key: 'password', label: 'Password', kind: 'secret' }],
        choices: orPage ? [{ id: 'page', label: `Sign in on ${server.name} instead` }] : [],
        error,
      })
      if (a.choice) return null
      try {
        return { login: await logIn(server, { userId, password: a.password }, d.fetch), password: a.password }
      } catch (e) {
        if (!(e instanceof MatrixAccountError)) throw e
        error = e.message
      }
    }
  }

  /** null: igor can use it. Otherwise why not, or that it's there and free. */
  async function about(userId: string): Promise<Said | { there: string } | null> {
    if (same(userId, ownerMatrixId() ?? '')) return { title: 'That’s your own account' }
    const a = d.accounts().find((x) => same(x.userId, userId))
    if (!a || !(await works(a))) return null
    return a.agentId ? { title: `${a.inUseBy} already uses that one` } : { there: a.id }
  }

  const works = async (a: MatrixAccount) => a.state !== 'signed_out' && (await stillSignedIn(d.config(a.id)!, d.fetch))

  /** Its chats are left when an assistant gets it, and on that page it's one click to pick an account somebody uses. false: not this one (it's signed out) */
  async function mayLeaveChats(f: ConnectFlow, login: LoginResult): Promise<boolean> {
    if (d.accounts().some((a) => same(a.userId, login.userId))) return true
    let ok = false
    try {
      const n = await chatCount(login, d.fetch)
      const choices = [
        { id: 'other', label: 'Choose another account' },
        { id: 'go', label: 'Use it anyway' },
      ]
      ok =
        !n || (await f.ask({ title: n === 1 ? 'It’s in a chat already' : `It’s in ${n} chats already`, detail: `${login.userId} will leave ${n === 1 ? 'it' : 'them all'}.`, choices })).choice === 'go'
      return ok
    } finally {
      if (!ok) await logout(login.server.base, login.token, d.fetch)
    }
  }

  async function add(f: ConnectFlow, again: MatrixAccount | undefined): Promise<string> {
    await ownId(f)
    if (again && (await works(again))) return again.id
    for (;;) {
      const got = again ? await signInTo(f, again.userId) : await anAccount(f)
      if ('there' in got) return got.there
      if (!(await mayLeaveChats(f, got.login))) continue
      const account = await keepSession(got.login, got.password, f, d)
      return d.save(account, d.accounts().find((a) => same(a.userId, account.userId))?.id ?? null)
    }
  }

  // ── one at a time ──
  function start(origin: string, again: string | undefined): MatrixSetup {
    // the page that's waited for would come back to an address that isn't there for them
    const moved = !!coming && home !== origin
    if (flow?.step && flow.step.kind !== 'failed' && which === again && !moved) {
      home = origin
      return now()
    }
    const signIn = again ? d.accounts().find((a) => a.id === again) : undefined
    if (again && !signIn) throw new MatrixAccountError('Matrix account not found.')
    flow?.stop()
    home = origin
    which = again
    added = null
    const f: Flow = new Flow(steps, () => {
      steps = Math.max(steps, f.last)
      if (flow === f) changed()
    })
    flow = f
    f.working('One moment')
    let late = false
    const timer = setTimeout(() => {
      late = true
      f.stop()
    }, TOO_LONG_MS)
    timer.unref()
    running = add(f, signIn)
      .then((id) => {
        if (flow !== f) return
        flow = null
        added = id
        changed()
      })
      .catch((e) => {
        if (flow !== f) return
        if (!(e instanceof MatrixAccountError || e instanceof FlowStopped)) log.error('adding a Matrix account failed', e)
        f.fail(late ? 'That took too long. Try again.' : e instanceof MatrixAccountError ? e.message : 'That didn’t work. Try again.')
      })
      .finally(() => clearTimeout(timer))
    return now()
  }

  function cancel(): MatrixSetup {
    const f = flow
    flow = null
    f?.stop()
    if (f) changed()
    return now()
  }

  return {
    current: now,
    start,
    cancel,
    answer(n: number, values: Record<string, string>): MatrixSetup {
      if (!flow?.answer(n, values)) throw new MatrixAccountError('That question is over. Look at what it asks now.', 409)
      return now()
    },
    async act(n: number): Promise<MatrixSetup> {
      if (!(await flow?.perform(n))) throw new MatrixAccountError('That step is over. Look at what it needs now.', 409)
      return now()
    },
    /** the browser is back from the sign-in page; false: nobody waits for it (any more) */
    back(key: string, loginToken: string): boolean {
      if (!coming || coming.key !== key || !loginToken) return false
      coming.take(loginToken)
      coming = null
      return true
    },
    async stop() {
      cancel()
      await running
    },
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** what the browser shows when it's back */
export function backPage(ok: boolean): Response {
  const [title, text] = ok ? ['That’s it here', 'You can close this and go back to igor.'] : ['This page is over', 'Go back to igor and open it again from there.']
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>igor</title><body style="font:16px system-ui;display:grid;place-content:center;height:90vh;text-align:center"><h1 style="font-size:20px;margin:0 0 8px">${title}</h1><p style="margin:0;opacity:.7">${text}</p>`,
    {
      status: ok ? 200 : 404,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        // its address had a sign-in in it
        'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      },
    },
  )
}
