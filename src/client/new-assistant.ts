// The assistant being made at /new: what was typed about it, and making it.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Agent, BrainId } from '@shared/types'
import { api } from './api'
import { forgetDraft, useDraft } from './draft'
import { agentsQuery, keys } from './queries'

export interface NewAssistant {
  name: string
  /** what they're for */
  job: string
  /** a data: URL */
  picture: string | null
  /** whose models they think with, when that was chosen */
  brain: BrainId | null
}

const DRAFT = 'igor.newAssistant'

export const useNewAssistant = () => useDraft<NewAssistant>(DRAFT, { name: '', job: '', picture: null, brain: null })

/** Makes it, and it says hello. The first one gets the Matrix account that was connected on the way to it. */
export function useMakeAssistant() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ name, job, picture, brain }: NewAssistant & { brain: BrainId }) => {
      const first = !(await qc.ensureQueryData(agentsQuery)).length
      // with several, Settings says which
      const ready = first ? (await qc.fetchQuery({ queryKey: keys.matrixAccounts, queryFn: api.matrixAccounts })).filter((a) => a.state === 'ready') : []
      const matrix = ready.length === 1 ? { matrixBotId: ready[0].id } : {}
      return api.createAgent({ name: name.trim(), description: job.trim(), instructions: '', brain, avatar: picture, hello: true, ...matrix })
    },
    onSuccess: (agent) => {
      forgetDraft(DRAFT)
      // before the refetch lands, or the first run starts over
      qc.setQueryData(keys.agents, (list: Agent[] | undefined) => [...(list ?? []).filter((a) => a.id !== agent.id), agent])
      void qc.invalidateQueries({ queryKey: keys.setup })
    },
  })
}
