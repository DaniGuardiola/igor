// The assistant being made at /new: what was typed about it, and making it.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Agent, BrainId, BrainStatus } from '@shared/types'
import { api } from './api'
import { forget, useRemembered } from './remembered'
import { agentsQuery, keys } from './queries'

export interface NewAssistant {
  name: string
  /** what they're for */
  job: string
  /** a data: URL */
  picture: string | null
  /** whose models they think with, when that was chosen */
  brain: BrainId | null
  /** which of them, when that was chosen */
  model: string | null
}

const KEY = 'igor.newAssistant'

export const useNewAssistant = () => useRemembered<NewAssistant>(KEY, { name: '', job: '', picture: null, brain: null, model: null })

/** The model that was chosen, or the provider's usual one: the choice may be from before another provider was picked. */
export const modelFor = (brain: BrainStatus, chosen: string | null) => (brain.models.some((m) => m.id === chosen) ? chosen! : brain.defaultModel)

/** Makes it, and it says hello. The first one gets the Matrix account that was connected on the way to it. */
export function useMakeAssistant() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ name, job, picture, brain, model }: Omit<NewAssistant, 'brain'> & { brain: BrainStatus }) => {
      const first = !(await qc.ensureQueryData(agentsQuery)).length
      // with several, Settings says which
      const ready = first ? (await qc.fetchQuery({ queryKey: keys.matrixAccounts, queryFn: api.matrixAccounts })).filter((a) => a.state === 'ready') : []
      const matrix = ready.length === 1 ? { matrixBotId: ready[0].id } : {}
      return api.createAgent({ name: name.trim(), description: job.trim(), instructions: '', brain: brain.id, model: modelFor(brain, model), avatar: picture, hello: true, ...matrix })
    },
    onSuccess: (agent) => {
      forget(KEY)
      // before the refetch lands, or the first run starts over
      qc.setQueryData(keys.agents, (list: Agent[] | undefined) => [...(list ?? []).filter((a) => a.id !== agent.id), agent])
      void qc.invalidateQueries({ queryKey: keys.setup })
    },
  })
}
