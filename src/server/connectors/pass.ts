// Proton Pass through the official `pass-cli` and the community MCP server (proton-pass-community-mcp,
// GPL-3.0-or-later; downloaded and built by Set up, see install.ts), with igor's write policy
// (pass-helper/write-policy.mjs): permanent deletes, overwrites without history and sharing ask the
// owner through MCP elicitation, which the connector manager maps to an igor approval. Secret
// injection and command execution are refused outright.
import path from 'node:path'
import { BUN_FLAGS } from '../../service/install'
import { paths } from '../config'
import { broken, connectorDir, expandHome, readValues, ready, type ConnectorDef } from './common'
import { download, installPass, PASS_MCP, passPackage, realRunner, type PassLayout } from './install'
import { childEnv, resolveBin, run } from './proc'
import { ownerName } from '../owner'

const ID = 'pass'
const NOT_INSTALLED = "pass-cli isn't installed (expected in ~/.local/bin). Get it from https://protonpass.github.io/pass-cli/."
const SERVER = path.join(paths.helpers, 'pass-helper/pass.mjs')
const layout = (): PassLayout => ({ runtime: path.join(connectorDir(ID), 'runtime') })

/** pass-cli: the program set in the settings, else found in the usual places */
const passBin = () => resolveBin(expandHome(readValues(ID)?.executable?.trim() || 'pass-cli'))

export const pass: ConnectorDef = {
  id: ID,
  name: 'Proton Pass',
  description: 'Your saved logins, passwords and 2FA codes (official pass-cli).',
  icon: 'key-round',
  capabilities: ['Find logins and read the fields needed', 'Generate 2FA codes', 'Save new logins and notes', 'Edit and trash items (permanent deletes ask first)'],
  installed: () => passPackage(layout()) !== null,
  install: async (progress, signal) => installPass(layout(), { run: realRunner, download, bun: process.execPath, progress, signal }),
  async health() {
    if (!passBin()) return broken(NOT_INSTALLED)
    return ready
  },
  async deepCheck() {
    const bin = passBin()
    if (!bin) return broken(NOT_INSTALLED)
    try {
      const r = await run(bin, ['vault', 'list', '--output', 'json'], { timeoutMs: 30_000, env: childEnv() })
      if (r.code === 0) return ready
      return { state: 'needs_setup', detail: 'Proton Pass is signed out — run `pass-cli login` on the Mac.' }
    } catch (e) {
      return broken(`pass-cli failed: ${(e as Error).message}`)
    }
  },
  settings: [{ key: 'executable', label: 'pass-cli program', kind: 'text', placeholder: 'pass-cli', help: 'Leave empty to find it in the usual places (like ~/.local/bin).' }],
  setupHint: () =>
    passPackage(layout())
      ? 'Proton Pass signs in on the Mac itself: run `pass-cli login` in Terminal once, then check again here.'
      : `Set up downloads ${PASS_MCP.name} ${PASS_MCP.version}, an open-source Proton Pass server, from its GitHub project and builds it on this Mac. Proton Pass itself signs in on the Mac: run \`pass-cli login\` in Terminal once.`,
  mcp: {
    launch() {
      const bin = passBin()
      if (!bin) throw new Error(NOT_INSTALLED)
      const pkg = passPackage(layout())
      if (!pkg) throw new Error('Proton Pass needs setting up first: press Set up on its connector page.')
      return { transport: 'stdio', command: process.execPath, args: [...BUN_FLAGS, SERVER], env: childEnv({ PASS_CLI_BIN: bin, PASS_MCP_DIR: pkg }), cwd: path.dirname(SERVER) }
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
        `${d} To sign in somewhere for ${ownerName()}: find the item here, read only the fields you need with pass_view_item, get a 2FA code with pass_generate_item_totp, and check the site's address matches the item before typing a password. Keep secrets out of replies, memory and files unless ${ownerName()} asks to see one.`,
      check_status: (d) => `${d} If the session is gone, ask ${ownerName()} to run \`pass-cli login\` on the Mac. A version warning alone doesn't mean sign-in failed.`,
      delete_item: (d) => `${d} Prefer pass_trash_item (reversible). Permanent deletion asks ${ownerName()} for approval.`,
    },
  },
}
