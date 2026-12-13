import type { Agent } from '@shared/types'

/** Three first things to ask, based on what the agent can reach. */
export function suggestionsFor(agent: Pick<Agent, 'connectors'>): string[] {
  const has = (re: RegExp) => agent.connectors.some((c) => re.test(c))
  const out: string[] = []
  if (has(/cal/)) out.push("What's on my calendar today?")
  if (has(/mail/)) out.push('Anything in my inbox I should deal with?')
  if (has(/beeper|chat/)) out.push('Did anyone message me that I forgot to answer?')
  out.push('Remind me tomorrow at 6pm to water the plants')
  if (out.length < 3) out.push('What can you help me with?')
  return out.slice(0, 3)
}
