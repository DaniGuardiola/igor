import type { Agent } from '@shared/types'

/** Up to three first things to ask, from what the assistant can reach. One that ends in … is for the owner to finish. */
export function suggestionsFor(agent: Pick<Agent, 'connectors'>): string[] {
  const has = (re: RegExp) => agent.connectors.some((c) => re.test(c))
  const out: string[] = []
  if (has(/\bcal|calendar|mail/)) out.push('Every weekday at 8, tell me what needs me today')
  if (has(/\bcal|calendar/)) out.push('What’s on my calendar today?')
  if (has(/mail/)) out.push('Anything in my inbox I should deal with?')
  if (has(/beeper|chat/)) out.push('Did anyone message me that I forgot to answer?')
  out.push('Remind me tomorrow at 6 to …')
  return out.slice(0, 3)
}
