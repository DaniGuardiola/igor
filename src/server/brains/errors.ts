// Turning brain failures into words for the owner. No fallback: the first sentence says what broke, the next one
// (if any) the way out; the run stops.
import { localParts, shortDay } from '../scheduler/time'

export type BrainErrorClass = 'auth' | 'account' | 'rate_limit' | 'quota' | 'model' | 'overloaded' | 'network' | 'context' | 'computer' | 'interrupted' | 'unknown'

/** Classifies free error text (stderr, result text, API error bodies). */
export function classifyText(text: string): BrainErrorClass {
  const t = text || ''
  if (
    /not logged in|please run \/login|authentication_error|authentication_failed|invalid api key|failed to authenticate|oauth token (?:has )?expired|401\b|unauthori[sz]ed|token_expired|refresh_token_(?:reused|expired|invalidated)|login required|sign in again/i.test(
      t,
    )
  )
    return 'auth'
  if (/credit balance|billing|purchase credits|spend limit|out of (?:usage )?credits|usage allocation|seat type doesn't include/i.test(t)) return 'quota'
  if (/you've hit your|you've reached your|usage limit|rate[_ ]limit|429\b|too many requests|usage_limit_exceeded/i.test(t)) return 'rate_limit'
  if (/prompt is too long|context (?:window|length|limit)|too many tokens|context_length_exceeded|context_overflow/i.test(t)) return 'context'
  if (/model.*(?:not found|does not exist|not available|not supported)|model_not_found|unsupported model/i.test(t)) return 'model'
  if (/overloaded|529\b|server_error|internal server error|503\b|502\b/i.test(t)) return 'overloaded'
  // the brain runs in igor's computer: the container (or Docker) is gone. ("OCI runtime exec failed"
  // alone is a command that couldn't start, e.g. a missing binary: not a stopped computer.)
  if (/container [\w.-]+ is (?:not running|restarting)|no such container|cannot connect to the docker daemon|context "[\w-]+" does not exist/i.test(t)) return 'computer'
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|fetch failed|network error|socket hang up|can't reach the api|connection lost/i.test(t)) return 'network'
  return 'unknown'
}

/** Maps the Agent SDK's assistant `error` code to a class. */
export function classifyClaudeCode(code: string, text = ''): BrainErrorClass {
  switch (code) {
    case 'authentication_failed':
    case 'cloud_credential_error':
      return 'auth'
    // signed in, and Claude wants something from them first
    case 'oauth_org_not_allowed':
    case 'account_on_hold':
    case 'verification_required':
      return 'account'
    case 'billing_error':
      return 'quota'
    case 'rate_limit':
      return classifyText(text) === 'quota' ? 'quota' : 'rate_limit'
    // Claude Code says server_error when it couldn't get to the API at all: the text says which
    case 'overloaded':
    case 'server_error':
      return classifyText(text) === 'network' ? 'network' : 'overloaded'
    case 'model_not_found':
      return 'model'
    case 'invalid_request':
      return classifyText(text) === 'context' ? 'context' : 'unknown'
    default:
      return classifyText(text)
  }
}

/** What OpenAI answered a ChatGPT model call with: by its code, which says more than the text. */
export function classifyOpenai(f: { status: number; code: string | null; message: string }): BrainErrorClass {
  const code = f.code ?? ''
  if (code === 'igor_unreachable') return 'network'
  // the person, their workspace or what they agreed to: another try won't help
  if (/user_not_eligible|^chatpass_/.test(code)) return 'account'
  if (f.status === 401) return 'auth'
  if (f.status === 429) return 'rate_limit'
  if (f.status >= 500) return 'overloaded'
  return classifyText(`${code} ${f.message}`)
}

function until(resetsAt: number | undefined, timezone: string): string {
  if (!resetsAt) return ''
  const d = new Date(resetsAt)
  if (Number.isNaN(d.getTime())) return ''
  const p = localParts(d, timezone)
  const day = p.date === localParts(new Date(), timezone).date ? '' : ` on ${shortDay(d, timezone)}`
  return ` until ${p.time}${day}`
}

/** a brain's status while the computer isn't up */
export const WAITING_DETAIL = 'The computer isn’t up yet.'

/**
 * The computer under a brain isn't answering. `reason` is the computer service's own sentence (fit for
 * the owner); Docker's raw output stays in the log.
 */
export function computerDownMessage(reason?: string): string {
  const why = reason?.trim().replace(/\s+/g, ' ').slice(0, 240)
  return why ? `The computer isn’t answering: ${/[.!?]$/.test(why) ? why : `${why}.`}` : 'The computer isn’t answering.'
}

const unexpected = (name: string, detail?: string) => `${name} stopped with an error${detail ? `: ${detail.slice(0, 300)}` : '.'}`

export function claudeErrorMessage(cls: BrainErrorClass, o: { timezone: string; resetsAt?: number; detail?: string; reason?: string; /** they use an API key, not a plan */ key?: boolean }): string {
  switch (cls) {
    case 'auth':
      return o.key ? 'Your Claude API key doesn’t work.' : 'Claude is signed out.'
    case 'account':
      return `Claude doesn’t let your account work right now${o.detail ? `: ${o.detail.slice(0, 300)}` : '. See claude.ai.'}`
    case 'rate_limit':
      return `Claude’s limit is reached${until(o.resetsAt, o.timezone)}.`
    case 'quota':
      return o.key ? 'Your Claude API credit is used up. Add more: platform.claude.com/settings/billing' : 'Your Claude plan has no usage left. See claude.ai/settings/usage'
    case 'model':
      return `Your ${o.key ? 'API key' : 'plan'} doesn’t have this Claude model. Choose another in their settings.`
    case 'overloaded':
      return 'Claude is busy right now.'
    case 'network':
      return 'This Mac can’t reach Claude.'
    case 'context':
      return 'This is too long for Claude.'
    case 'computer':
      return computerDownMessage(o.reason)
    case 'interrupted':
      return 'Stopped.'
    default:
      return unexpected('Claude', o.detail)
  }
}

export function chatgptErrorMessage(cls: BrainErrorClass, o: { detail?: string; reason?: string }): string {
  switch (cls) {
    case 'auth':
      return 'ChatGPT is signed out.'
    case 'rate_limit':
      return 'Your ChatGPT limit is reached for now. See Usage in ChatGPT’s settings.'
    case 'quota':
      return 'Your ChatGPT plan has no usage left. See Usage in ChatGPT’s settings.'
    case 'model':
      return 'Your plan doesn’t have this ChatGPT model. Choose another in their settings.'
    case 'overloaded':
      return 'ChatGPT is busy right now.'
    case 'network':
      return 'This Mac can’t reach ChatGPT.'
    case 'context':
      return 'This is too long for ChatGPT.'
    case 'account':
      return 'This ChatGPT account can’t be used in other apps. Plus and Pro can.'
    case 'computer':
      return computerDownMessage(o.reason)
    case 'interrupted':
      return 'Stopped.'
    default:
      return unexpected('ChatGPT', o.detail)
  }
}
