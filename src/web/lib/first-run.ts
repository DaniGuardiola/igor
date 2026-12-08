// Where you are in the first run (../routes/first-run.tsx), as it is in the address: ?step=…&with=claude, nothing for the first step.
import type { BrainId } from '@shared/types'

export const STEPS = ['provider', 'connect', 'apps', 'you', 'assistant'] as const
export type Step = (typeof STEPS)[number]

export interface FirstRunSearch {
  step?: Exclude<Step, 'provider'>
  with?: BrainId
}

export function firstRunSearch(s: Record<string, unknown>): FirstRunSearch {
  const step = STEPS.find((x) => x === s.step)
  return step && step !== 'provider' && (s.with === 'claude' || s.with === 'chatgpt') ? { step, with: s.with } : {}
}
