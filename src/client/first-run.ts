// Where you are in the first run (web/routes/first-run.tsx), as it is in the address: ?step=connections&open=drive, nothing for the first step.

export const STEPS = ['you', 'assistant', 'connections', 'channels', 'providers'] as const
export type Step = (typeof STEPS)[number]

export interface FirstRunSearch {
  step?: Exclude<Step, 'you'>
  /** the one being connected: a provider, an app, or matrix */
  open?: string
}

export function firstRunSearch(s: Record<string, unknown>): FirstRunSearch {
  const step = STEPS.find((x) => x === s.step)
  const open = typeof s.open === 'string' && /^[a-z0-9-]{1,60}$/.test(s.open) ? s.open : undefined
  return { ...(step && step !== 'you' && { step }), ...(open && step !== 'you' && step !== 'assistant' && { open }) }
}

/** The step that can be shown: nothing comes before both have a name, the owner and the assistant. */
export const stepFor = (wanted: Step, you: string, assistant: string): Step => (!you.trim() ? 'you' : wanted !== 'you' && !assistant.trim() ? 'assistant' : wanted)
