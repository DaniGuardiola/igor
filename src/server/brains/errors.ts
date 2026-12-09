// Turning brain failures into one clear sentence for the owner. No fallback: the message says what broke
// and how to fix it; the run stops.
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
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|fetch failed|network error|socket hang up/i.test(t)) return 'network'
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
    case 'overloaded':
    case 'server_error':
      return 'overloaded'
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

function resetPhrase(resetsAt: number | undefined, timezone: string): string {
  if (!resetsAt) return ''
  const d = new Date(resetsAt)
  if (Number.isNaN(d.getTime())) return ''
  const p = localParts(d, timezone)
  const day = p.date === localParts(new Date(), timezone).date ? '' : ` on ${shortDay(d, timezone)}`
  return ` It resets at ${p.time}${day}.`
}

/** a brain's status while igor's computer isn't up */
export const WAITING_DETAIL = 'igor’s computer isn’t up yet.'

/**
 * The computer under a brain isn't answering. `reason` is the computer service's own sentence (fit for
 * the owner); Docker's raw output stays in the log.
 */
export function computerDownMessage(brain: string, reason?: string): string {
  const why = reason?.trim().replace(/\s+/g, ' ').slice(0, 240)
  return why
    ? `${brain} works on igor's computer, which isn't answering right now: ${/[.!?]$/.test(why) ? why : `${why}.`} See the Computer page.`
    : `${brain} works on igor's computer, which isn't answering right now. It usually comes back by itself within a minute: try again then, or check the Computer page.`
}

export function claudeErrorMessage(cls: BrainErrorClass, o: { timezone: string; resetsAt?: number; detail?: string; reason?: string; /** they use an API key, not a plan */ key?: boolean }): string {
  switch (cls) {
    case 'auth':
      return o.key ? 'Your Claude API key doesn’t work. Change it in Settings, then try again.' : 'Claude is signed out. Sign in from Settings, then try again.'
    case 'account':
      return `Claude doesn’t let your account work right now${o.detail ? `: ${o.detail.slice(0, 300)}` : '. See https://claude.ai.'}`
    case 'rate_limit':
      return `Claude's usage limit is reached for now.${resetPhrase(o.resetsAt, o.timezone)}`
    case 'quota':
      if (o.key) return 'Your Claude API credit is used up. Add more at https://platform.claude.com/settings/billing.'
      return "Your Claude plan is out of usage that waiting won't bring back (spend limit or credits). Check https://claude.ai/settings/usage."
    case 'model':
      return `This Claude model isn't available ${o.key ? 'with your API key' : 'on your plan'}. Pick another model in the agent's settings.`
    case 'overloaded':
      return "Claude's servers are busy or failing right now. Try again in a bit."
    case 'network':
      return "igor can't reach Claude's servers. Check the Mac's internet connection."
    case 'context':
      return 'This conversation got too long for Claude. Start a fresh one.'
    case 'computer':
      return computerDownMessage('Claude', o.reason)
    case 'interrupted':
      return 'Stopped.'
    default:
      return `Claude stopped with an unexpected error${o.detail ? `: ${o.detail.slice(0, 300)}` : '.'}`
  }
}

export function chatgptErrorMessage(cls: BrainErrorClass, o: { detail?: string; reason?: string }): string {
  switch (cls) {
    case 'auth':
      return 'ChatGPT is signed out. Sign in from Settings, then try again.'
    case 'rate_limit':
      return "You've reached your ChatGPT plan's usage limit for now. See ChatGPT → Settings → Usage."
    case 'quota':
      return 'Your ChatGPT plan has no usage left for this. See ChatGPT → Settings → Usage.'
    case 'model':
      return "This ChatGPT model isn't available on your plan. Pick another model in the agent's settings."
    case 'overloaded':
      return "ChatGPT's servers are busy or failing right now. Try again in a bit."
    case 'network':
      return "igor can't reach ChatGPT. Check the Mac's internet connection."
    case 'context':
      return 'This conversation got too long for ChatGPT. Start a fresh one.'
    case 'account':
      return 'This ChatGPT account can’t be used in other apps. Plus and Pro can.'
    case 'computer':
      return computerDownMessage('ChatGPT', o.reason)
    case 'interrupted':
      return 'Stopped.'
    default:
      return `ChatGPT stopped with an unexpected error${o.detail ? `: ${o.detail.slice(0, 300)}` : '.'}`
  }
}
