// Which tool providers an agent gets, in the order the model sees them. main.ts registers these.
import type { Agent } from '@shared/types'
import type { Services } from '../services'
import type { ToolDef } from './types'

/** a draft can't plan for later yet: nothing fires for an assistant still being set up */
export const schedulerToolsFor =
  (s: Services) =>
  (agent: Agent): ToolDef[] =>
    agent.setup ? [] : s.scheduler.tools(agent)
