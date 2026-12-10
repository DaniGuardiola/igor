// Proton Pass through Proton's own `pass-cli` and the community MCP server (proton-pass-community-mcp,
// GPL-3.0-or-later; downloaded and built when connecting, see install.ts), with igor's write policy
// (pass-helper/write-policy.mjs): permanent deletes, overwrites without history and sharing ask the
// owner through MCP elicitation, which the connector manager maps to an igor approval. Secret
// injection and command execution are refused outright.
import fs from 'node:fs'
import path from 'node:path'
import { BUN_FLAGS } from '../../service/install'
import { paths } from '../config'
import { FlowStopped, type ConnectFlow } from '../flow'
import { logger } from '../log'
import { ownerName } from '../owner'
import { broken, connectorDir, errMsg, ready, signedOut, type ConnectorDef } from './common'
import { download, installPass, passPackage, realRunner } from './install'
import { askToSignIn, forLog, Runtime, SignIns, Talk, UNREACHABLE } from './own'
import { childEnv, run } from './proc'
import { getProgram, signedBy, type GetOptions, type Program } from './programs'

const log = logger('connectors')
const ID = 'pass'
const NAME = 'Proton Pass'
const VERSION = '2.8.1'
const [arch, hash] =
  process.arch === 'arm64' ? ['aarch64', 'dd601161729ab9df322168da17da8e17d348a5cd8d4d681d938fe36a4dff938b'] : ['x86_64', 'c5961c822ea34aecc1d4a2443a3f905d4b7197a7196f4df00b75b24605b4b5ee']
const PROGRAM: Program = {
  name: 'Proton’s Pass CLI',
  from: 'Proton',
  url: `https://proton.me/download/pass-cli/${VERSION}/pass-cli-macos-${arch}`,
  sha: { algorithm: 'sha256', hash },
  signature: signedBy('2SB5Z68H26'),
}
const SERVER = path.join(paths.helpers, 'pass-helper/pass.mjs')
const layout = { runtime: path.join(connectorDir(ID), 'runtime') }
const BIN = path.join(layout.runtime, `pass-cli-${VERSION}`)
/** what pass-cli says when the sign-in is over. Whatever else goes wrong (no internet, Proton is down) is something else. */
const OVER = 'requires an authenticated client|session has been invalidated'

async function getAll({ signal, progress }: GetOptions) {
  if (!fs.existsSync(BIN)) {
    await getProgram(PROGRAM, BIN, { signal, progress: (p) => progress?.(p === null ? null : p * 0.7) })
    for (const f of fs.readdirSync(layout.runtime)) if (f.startsWith('pass-cli-') && f !== path.basename(BIN)) fs.rmSync(path.join(layout.runtime, f), { force: true })
  }
  if (passPackage(layout)) return
  try {
    await installPass(layout, { run: realRunner, download, bun: process.execPath, progress: (p) => progress?.(0.7 + p * 0.3), signal })
  } catch (e) {
    if (signal?.aborted) throw new FlowStopped()
    log.warn(`${ID}: getting its server failed`, errMsg(e))
    throw new Error(`Getting ${NAME} ready didn’t work. Check the internet connection and try again.`)
  }
}

const runtime = new Runtime(NAME, () => fs.existsSync(BIN) && passPackage(layout) !== null, getAll)

/**
 * For everything that runs pass-cli. Without its own folder and key file it would use the sign-in of the owner's Terminal; and
 * with their home it gets at their Keychain, where it removes the Terminal's key when an account may not use it.
 */
const env = (dir: string, extra: Record<string, string> = {}) =>
  childEnv({ HOME: dir, PROTON_PASS_SESSION_DIR: dir, PROTON_PASS_KEY_PROVIDER: 'fs', PROTON_PASS_NO_UPDATE_CHECK: '1', PROTON_PASS_DISABLE_TELEMETRY: '1', ...extra })

const hasSession = (dir: string) => fs.existsSync(path.join(dir, '.session/session.json'))

const signIns = new SignIns(ID, async (dir) => {
  if (!hasSession(dir) || !fs.existsSync(BIN)) return
  const r = await run(BIN, ['logout'], { timeoutMs: 20_000, env: env(dir) })
  // one that was never finished has nothing to end
  if (r.code !== 0 && !new RegExp(OVER).test(r.stderr)) throw new Error(`exit ${r.code}`)
})

/** The other end of the pipe, if somebody is reading from it. */
function reader(pipe: string): number | null {
  try {
    return fs.openSync(pipe, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)
  } catch {
    return null
  }
}

/**
 * Until it's done. Some accounts have an extra password for Pass: pass-cli reads that from a file when it needs it, which is a
 * pipe here, so the owner is asked only if pass-cli asks.
 */
async function finish(flow: ConnectFlow, talk: Talk, pipe: string) {
  let error: string | undefined
  while (!talk.over) {
    const fd = reader(pipe)
    if (fd === null) {
      await talk.news(250)
      continue
    }
    try {
      const { password } = await flow.ask({ title: 'Your Pass extra password', error, fields: [{ key: 'password', label: 'Extra password', kind: 'secret' }] })
      fs.writeSync(fd, password)
    } finally {
      fs.closeSync(fd)
    }
    flow.working('Signing in')
    // before it asks again it says so: until then the pipe may still be open for the last answer
    if (await talk.until((s) => s.includes('Incorrect extra password'), 120_000)) error = 'That’s not it. Try again.'
  }
}

function explain(said: string): string {
  if (/not included in your current plan/i.test(said)) return 'Your Proton plan doesn’t include this. It needs Pass Plus or a Proton bundle.'
  if (/timed out after/i.test(said)) return 'That sign-in ran out. Try again.'
  if (/too many incorrect/i.test(said)) return 'That extra password isn’t right. Try again.'
  return 'Signing in to Proton didn’t work. Try again.'
}

export const pass: ConnectorDef = {
  id: ID,
  name: NAME,
  description: 'Your saved logins, passwords and 2FA codes.',
  icon: 'key-round',
  capabilities: ['Find logins and read the fields needed', 'Generate 2FA codes', 'Save new logins and notes', 'Edit and trash items (permanent deletes ask first)'],
  via: 'Proton’s Pass CLI',
  async connect(flow) {
    await runtime.ensure(flow)
    flow.working('Getting a sign-in link')
    const dir = signIns.make()
    const pipe = path.join(dir, 'extra-password')
    let talk: Talk | undefined
    try {
      await run('/usr/bin/mkfifo', ['-m', '600', pipe], { timeoutMs: 5_000 })
      talk = new Talk(BIN, ['login'], env(dir, { PROTON_PASS_EXTRA_PASSWORD_FILE: pipe }), flow.signal)
      const url = await talk.until((s) => /https:\/\/account\.proton\.me\/\S+(?=\s)/.exec(s)?.[0], 120_000)
      if (!url) throw new Error(UNREACHABLE)
      flow.you({ title: 'Sign in to Proton', action: { label: 'Open Proton', url } })
      // pass-cli gives up after 10 minutes
      if (await talk.until((s) => s.includes('Web authentication succeeded'), 15 * 60_000)) {
        flow.working('Signing in')
        await finish(flow, talk, pipe)
      }
      if (talk.code !== 0 || !hasSession(dir)) {
        log.warn(`${ID}: signing in failed: ${forLog(talk.said)}`)
        throw new Error(explain(talk.said))
      }
      fs.rmSync(pipe)
      signIns.use(dir)
      return { account: /Successfully logged in as (\S+@\S+)/.exec(talk.said)?.[1] ?? null }
    } finally {
      await talk?.stop()
      void signIns.discard(dir)
    }
  },
  disconnect: () => signIns.discard(),
  async health() {
    return runtime.missing() ?? (hasSession(signIns.dir) ? ready : signedOut('Proton signed igor out.'))
  },
  async deepCheck() {
    const h = await pass.health()
    if (h.state !== 'ready') return h
    try {
      const r = await run(BIN, ['info', '--output', 'json'], { timeoutMs: 45_000, env: env(signIns.dir) })
      if (r.code === 0) return { ...ready, linked: { account: JSON.parse(r.stdout).email ?? null } }
      if (new RegExp(OVER).test(r.stderr)) return signedOut('Proton signed igor out.')
    } catch (e) {
      log.debug(`${ID}: check failed`, errMsg(e))
    }
    return broken(UNREACHABLE)
  },
  mcp: {
    launch() {
      const pkg = passPackage(layout)
      if (!pkg || !runtime.there()) throw new Error(Runtime.COMING)
      return {
        transport: 'stdio',
        command: process.execPath,
        args: [...BUN_FLAGS, SERVER],
        env: env(signIns.dir, { PASS_CLI_BIN: BIN, PASS_MCP_DIR: pkg, PASS_OVER: OVER, PASS_SIGNED_OUT: askToSignIn(NAME) }),
        cwd: path.dirname(SERVER),
      }
    },
    timeoutMs: 120_000,
    effects: {
      check_status: 'read',
      view_session_info: 'read',
      list_vaults: 'read',
      list_items: 'read',
      search_items: 'read',
      view_item: 'read',
      generate_item_totp: 'read',
      generate_random_password: 'read',
      generate_passphrase: 'read',
      list_item_members: 'read',
      list_vault_members: 'read',
      create_vault: 'write',
      create_login_item: 'write',
      create_note_item: 'write',
      create_credit_card_item: 'write',
      create_wifi_item: 'write',
      create_item_alias: 'write',
      move_item: 'write',
      trash_item: 'write',
      untrash_item: 'write',
      // guarded by the write policy: it asks the owner itself (elicitation → igor approval) when needed
      update_item: 'write',
      delete_item: 'write',
      download_item_attachment: 'write',
    },
    hide: [
      'inject',
      'run',
      'view_user_info',
      'list_shares',
      'list_invites',
      'accept_invite',
      'reject_invite',
      'view_settings',
      'set_default_vault',
      'unset_default_vault',
      'score_password',
      'generate_totp',
      'update_vault',
      'share_vault',
      'transfer_vault',
      'delete_vault',
      'update_vault_member',
      'remove_vault_member',
      'create_login_item_from_template',
      'create_custom_item',
      'create_identity_item',
      'update_item_member',
      'remove_item_member',
      'share_item',
    ],
    descriptions: {
      search_items: (d) =>
        `${d} Name the vault (vaultName, from pass_list_vaults): without one it fails. Not sure which? Search each. To sign in somewhere for ${ownerName()}: find the item here, read only the fields you need with pass_view_item, get a 2FA code with pass_generate_item_totp, and check the site's address matches the item before typing a password. Keep secrets out of replies, memory and files unless ${ownerName()} asks to see one.`,
      list_items: (d) => `${d} Prefer pass_search_items. When listing, keep pageSize at 30 or less and page on with nextCursor.`,
      check_status: (d) => `${d} If it's signed out, ask ${ownerName()} to sign in again on its page in igor. A version warning alone doesn't mean sign-in failed.`,
      delete_item: (d) => `${d} Prefer pass_trash_item (reversible). Permanent deletion asks ${ownerName()} for approval.`,
    },
  },
}
