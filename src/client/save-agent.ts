// Changing an assistant: what was chosen shows at once, and goes back with a message when igor says no.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AgentDetail, UpdateAgentInput } from '@shared/api'
import type { Agent } from '@shared/types'
import { api, humanError } from './api'
import { host } from './host'
import { keys } from './queries'

export function useSaveAgent(id: string) {
  const qc = useQueryClient()
  const key = ['saveAgent', id]
  const show = (agent: (a: Agent) => Agent, detail: (d: AgentDetail) => AgentDetail) => {
    qc.setQueryData(keys.agents, (list: Agent[] | undefined) => list?.map((a) => (a.id === id ? agent(a) : a)))
    qc.setQueryData(keys.agent(id), (d: AgentDetail | undefined) => d && detail(d))
  }
  return useMutation({
    mutationKey: key,
    // one after the other, as they were chosen
    scope: { id: key.join() },
    mutationFn: (change: UpdateAgentInput) => api.updateAgent(id, change),
    onMutate: async ({ instructions, matrixBotId, ...change }) => {
      await qc.cancelQueries({ queryKey: keys.agent(id) })
      await qc.cancelQueries({ queryKey: keys.agents })
      show(
        (a) => ({ ...a, ...change }),
        (d) => ({ ...d, agent: { ...d.agent, ...change }, instructions: instructions ?? d.instructions, matrix: matrixBotId === null ? null : d.matrix }),
      )
    },
    onError: (e) => host.error(humanError(e)),
    onSuccess: (now, change) => {
      if (qc.isMutating({ mutationKey: key }) > 1) return
      show(
        () => now.agent,
        () => now,
      )
      if (change.matrixBotId !== undefined) void qc.invalidateQueries({ queryKey: keys.matrixAccounts })
      if (change.avatar !== undefined) void qc.invalidateQueries({ queryKey: keys.avatars(id) })
    },
    onSettled: () => {
      // more is on its way: that one's answer has it all
      if (qc.isMutating({ mutationKey: key }) > 1) return
      void qc.invalidateQueries({ queryKey: keys.agent(id) })
      void qc.invalidateQueries({ queryKey: keys.agents })
    },
  })
}
