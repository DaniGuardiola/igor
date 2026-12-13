// What to say of a provider.
import type { BrainStatus } from '@shared/types'

/** Somebody is signed in (whether it can answer right now is another matter) */
export const isConnected = (b: BrainStatus) => !!b.account

/** "sam@example.com · Max" */
export const accountLine = (b: BrainStatus) => (b.account ? [b.account.label, b.account.plan].filter(Boolean).join(' · ') : null)

/** What's wrong with one that's connected, in a word or a sentence; null: nothing, or it only waits for the computer. */
export const brainTrouble = (b: BrainStatus) =>
  b.state === 'rate_limited' ? (b.detail ?? 'Resting') : b.state === 'signed_out' ? 'Signed out' : b.state === 'unavailable' ? (b.detail ?? 'Not available') : null

/** a sign-in that ends by itself is worth saying this long before */
const SOON = 10 * 86_400_000

/** "3 January", when the sign-in ends soon */
export function endsSoon(b: BrainStatus, now = Date.now()) {
  const at = b.account?.endsAt ? Date.parse(b.account.endsAt) : NaN
  return at - now < SOON ? new Date(at).toLocaleDateString([], { day: 'numeric', month: 'long' }) : null
}
