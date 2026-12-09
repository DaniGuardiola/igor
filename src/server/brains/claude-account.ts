// Whose Claude account igor uses: the owner's plan, signed in to Claude Code in igor's computer (which keeps that sign-in;
// igor never sees it), or their API key, kept in secrets/. One or the other.
import fs from 'node:fs'
import path from 'node:path'
import type { BrainAccount } from '@shared/types'
import { paths, readSecret, writeSecret } from '../config'
import { computerAbsent, exec } from '../computer/docker'
import { kvDelete, kvGet, kvSet } from '../db'
import { logger } from '../log'
import { CLAUDE_CONFIG_DIR, CLAUDE_IN_COMPUTER, KEY_ENV, redactTokens } from './claude-spawn'

const log = logger('claude')

const KEY_SECRET = 'claude-api-key'
/** the plan's account as Claude Code last told it, for while the computer isn't up; `ended`: it's signed out since, and not by the owner */
const PLAN = 'claude.plan'
/** the owner left the plan's account, and Claude Code doesn't know yet */
const LEAVE = 'claude.leave'

export const readKey = () => readSecret(KEY_SECRET) || null
export const saveKey = (key: string) => writeSecret(KEY_SECRET, key)
export const forgetKey = () => fs.rmSync(path.join(paths.secrets, KEY_SECRET), { force: true })

const plan = () => kvGet<{ account: BrainAccount; ended: boolean }>(PLAN)
export const planEnded = () => !!plan()?.ended
export const leaving = () => !!kvGet(LEAVE)

/** what Claude Code says now; null: nobody is signed in */
export function rememberPlan(account: BrainAccount | null) {
  const before = plan()
  if (account) kvSet(PLAN, { account, ended: false })
  else if (before && !before.ended) kvSet(PLAN, { ...before, ended: true })
}

/** the owner signed in with a plan: that's what igor uses from here on */
export function usePlan(account: BrainAccount) {
  rememberPlan(account)
  kvDelete(LEAVE)
  forgetKey()
}

export function leavePlan() {
  kvDelete(PLAN)
  kvSet(LEAVE, true)
}

/** the account in use as far as igor knows, without asking anybody */
export function knownAccount(): BrainAccount | null {
  const key = readKey()
  if (key) return { kind: 'key', label: `API key ···${key.slice(-4)}`, plan: null, endsAt: null }
  const p = plan()
  return p && !p.ended ? p.account : null
}

/** waiting: the computer isn't up. silent: it is, but there was no answer. */
export type Asked = { state: 'in' | 'out' | 'missing' | 'waiting' | 'silent'; plan: BrainAccount | null }

const claudeAuth = (args: string[], key: string | null, timeoutMs: number) =>
  exec([CLAUDE_IN_COMPUTER, 'auth', ...args, '--json'], { timeoutMs, cwd: '/config', env: { CLAUDE_CONFIG_DIR }, secretEnv: key ? { [KEY_ENV]: key } : undefined })

/** Asks Claude Code in the computer who is signed in (with a key: only whether it's there, it takes any key for a good one). */
export async function askClaude(key: string | null): Promise<Asked> {
  const r = await claudeAuth(['status'], key, 20_000)
  // it fails when nobody is signed in, with an answer all the same. The answer has their email: never log it.
  if (key && /"loggedIn"/.test(r.stdout)) return { state: 'in', plan: null }
  const answer = parseStatus(r.stdout)
  if (answer) return { state: answer.plan ? 'in' : 'out', plan: answer.plan }
  if (computerAbsent(r.stderr)) return { state: 'waiting', plan: null }
  if (r.code === 126 || r.code === 127 || /executable file not found|no such file or directory/i.test(r.stderr)) return { state: 'missing', plan: null }
  log.warn(`Claude Code didn't say who is signed in: ${redactTokens(r.stderr, key).slice(0, 300) || `exit ${r.code}`}`)
  return { state: 'silent', plan: null }
}

function parseStatus(stdout: string): { plan: BrainAccount | null } | null {
  let j: { loggedIn?: unknown; authMethod?: unknown; storedClaudeAiLogin?: unknown; email?: unknown; subscriptionType?: unknown; loginExpiresAt?: unknown }
  try {
    j = JSON.parse(stdout)
  } catch {
    return null
  }
  if (typeof j?.loggedIn !== 'boolean') return null
  if (!j.loggedIn) return { plan: null }
  // a settings file in the computer can name another account; igor's turns don't read it and use the one that's signed in
  if (j.authMethod !== 'claude.ai' && j.storedClaudeAiLogin !== true) {
    log.warn(`Claude Code in the computer isn't signed in with the owner's plan but by "${String(j.authMethod).slice(0, 40)}"`)
    return { plan: null }
  }
  const type = typeof j.subscriptionType === 'string' && /^[a-z]+$/i.test(j.subscriptionType) ? j.subscriptionType : null
  const ends = typeof j.loginExpiresAt === 'string' ? Date.parse(j.loginExpiresAt) : NaN
  return {
    plan: {
      kind: 'subscription',
      label: typeof j.email === 'string' && j.email ? j.email : 'Claude account',
      plan: type && type[0].toUpperCase() + type.slice(1),
      endsAt: Number.isNaN(ends) ? null : new Date(ends).toISOString(),
    },
  }
}

/** Signs Claude Code out in the computer. False: that has to wait, nobody can be asked. */
export async function signOutThere(): Promise<boolean> {
  const r = await claudeAuth(['logout'], null, 30_000)
  if (r.code !== 0) {
    if (computerAbsent(r.stderr)) return false
    log.warn(`Claude Code didn't sign out, removing its sign-in instead: ${redactTokens(r.stderr).slice(0, 300) || `exit ${r.code}`}`)
    const rm = await exec(['rm', '-f', '--', `${CLAUDE_CONFIG_DIR}/.credentials.json`], { timeoutMs: 20_000, cwd: '/' })
    if (rm.code !== 0) return false
  }
  kvDelete(LEAVE)
  log.info('Claude Code is signed out in the computer')
  return true
}

/** Does Claude take this key? It costs nothing to ask. */
export async function tryKey(key: string, api: string): Promise<'ok' | 'wrong' | 'busy' | 'offline'> {
  // (anything else can't even be sent)
  if (!/^[\x21-\x7e]+$/.test(key)) return 'wrong'
  try {
    const r = await fetch(`${api}/v1/models?limit=1`, { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(15_000) })
    if (r.ok) return 'ok'
    if (r.status === 401) return 'wrong'
    // a good key that just may not list models
    if (r.status === 403) return ((await r.json().catch(() => null)) as { error?: { type?: string } } | null)?.error?.type === 'permission_error' ? 'ok' : 'wrong'
    return 'busy'
  } catch {
    return 'offline'
  }
}
