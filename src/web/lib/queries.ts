// Query keys and hooks for lists and metadata. The open thread's messages live in useThread, not here.
import { QueryClient, queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import type { Agent, ConnectorDetail, ConnectorInfo, SetupState } from '@shared/types'
import { api, humanError } from './api'

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      gcTime: 5 * 60_000,
      retry: (count, err) => count < 2 && !(err instanceof Error && 'status' in err && (err as { status: number }).status === 404),
      refetchOnWindowFocus: true,
    },
    mutations: {
      onError: (e) => toast.error(humanError(e)),
    },
  },
})

export const keys = {
  setup: ['setup'] as const,
  profile: ['profile'] as const,
  agents: ['agents'] as const,
  agent: (id: string) => ['agent', id] as const,
  tasks: (agentId: string) => ['tasks', agentId] as const,
  schedules: (agentId: string) => ['schedules', agentId] as const,
  watches: (agentId: string) => ['watches', agentId] as const,
  todos: (agentId: string) => ['todos', agentId] as const,
  thread: (id: string) => ['thread', id] as const,
  approvals: (agentId: string) => ['approvals', agentId] as const,
  connectors: ['connectors'] as const,
  connector: (id: string) => ['connector', id] as const,
  brains: ['brains'] as const,
  chatgptLogin: ['chatgptLogin'] as const,
  claudeLogin: ['claudeLogin'] as const,
  computer: ['computer'] as const,
  computerHealth: ['computerHealth'] as const,
  fileRoots: ['fileRoots'] as const,
  files: (path: string) => ['files', path] as const,
  fileContent: (path: string) => ['fileContent', path] as const,
  fileHistory: (path: string) => ['fileHistory', path] as const,
  agentSees: (id: string) => ['agentSees', id] as const,
  takeover: (token: string) => ['takeover', token] as const,
  memory: (agentId: string) => ['memory', agentId] as const,
  memoryFile: (path: string) => ['memoryFile', path] as const,
  avatars: (agentId: string) => ['avatars', agentId] as const,
  matrixAccounts: ['matrixAccounts'] as const,
  service: ['service'] as const,
  command: ['command'] as const,
  webAccess: ['webAccess'] as const,
  voiceNotes: ['voiceNotes'] as const,
}

export const setupQuery = queryOptions({ queryKey: keys.setup, queryFn: api.setup })
export const agentsQuery = queryOptions({ queryKey: keys.agents, queryFn: api.agents })

export const useSetup = () => useQuery(setupQuery)
export const useProfile = () => useQuery({ queryKey: keys.profile, queryFn: api.getProfile })

/** The owner's name for UI copy, or `fallback` ("you") until onboarding asked for it. */
export function useOwnerName(fallback = 'you'): string {
  const setup = useSetup()
  return setup.data?.owner?.name.trim() || fallback
}

/** Save the owner's profile and refresh everything that shows it. */
export function useSaveProfile() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: api.putProfile,
    onSuccess: (profile) => {
      qc.setQueryData(keys.profile, profile)
      qc.setQueryData(keys.setup, (s: SetupState | undefined) => (s ? { ...s, owner: profile } : s))
      void qc.invalidateQueries({ queryKey: keys.setup })
      // USER.md is the "about" text: the memory views show it too
      void qc.invalidateQueries({ queryKey: ['memory'] })
      void qc.invalidateQueries({ queryKey: ['memoryFile'] })
    },
  })
}
/**
 * Every assistant, drafts included (`setup: true`). Drafts never show up as normal assistants: lists
 * filter them out and show them as "Finish setting up" instead.
 */
export const useAgents = () => useQuery(agentsQuery)

/**
 * A finished assistant by its slug. `moved` is set when the slug is an old one (the slug follows the
 * name) or belongs to a draft: the page then redirects instead of showing "no assistant".
 */
export function useAgentBySlug(slug: string): {
  agent: Agent | undefined
  moved: { to: 'chat'; slug: string } | { to: 'setup'; id: string } | null
  isLoading: boolean
  error: unknown
} {
  const q = useAgents()
  const list = q.data ?? []
  const agent = list.find((a) => a.slug === slug && !a.setup)
  let moved: { to: 'chat'; slug: string } | { to: 'setup'; id: string } | null = null
  if (!agent) {
    const other = list.find((a) => a.slug === slug) ?? list.find((a) => a.previousSlugs?.includes(slug))
    if (other) moved = other.setup ? { to: 'setup', id: other.id } : { to: 'chat', slug: other.slug }
  }
  return { agent, moved, isLoading: q.isLoading, error: q.error }
}

/** Pictures this assistant has had, including the ones it drew. */
export const useAgentAvatars = (id: string | undefined) => useQuery({ queryKey: keys.avatars(id ?? ''), queryFn: () => api.agentAvatars(id!), enabled: !!id })

export const useMatrixAccounts = () => useQuery({ queryKey: keys.matrixAccounts, queryFn: api.matrixAccounts })

export const useService = () => useQuery({ queryKey: keys.service, queryFn: api.service })
/** The machine igor runs on, from where this page is looked at: "this Mac", or its name. */
export function useMachine(): string {
  const m = useQuery({ queryKey: keys.service, queryFn: api.service, staleTime: 60_000 }).data?.machine
  if (!m) return 'igor’s machine'
  return m.here ? (m.os === 'mac' ? 'this Mac' : 'this machine') : m.name
}
export const useCommand = () => useQuery({ queryKey: keys.command, queryFn: api.command })
export const useVoiceNotes = () => useQuery({ queryKey: keys.voiceNotes, queryFn: api.voiceNotes })
export const useWebAccess = () => useQuery({ queryKey: keys.webAccess, queryFn: api.webAccess })

export const useAgentDetail = (id: string | undefined) => useQuery({ queryKey: keys.agent(id ?? ''), queryFn: () => api.agent(id!), enabled: !!id })

export const useThreadMeta = (id: string | undefined) => useQuery({ queryKey: keys.thread(id ?? ''), queryFn: () => api.thread(id!), enabled: !!id, staleTime: 5_000 })

export const useTasks = (agentId: string | undefined) => useQuery({ queryKey: keys.tasks(agentId ?? ''), queryFn: () => api.tasks(agentId!), enabled: !!agentId })
export const useSchedules = (agentId: string | undefined) => useQuery({ queryKey: keys.schedules(agentId ?? ''), queryFn: () => api.schedules(agentId!), enabled: !!agentId })
export const useWatches = (agentId: string | undefined) => useQuery({ queryKey: keys.watches(agentId ?? ''), queryFn: () => api.watches(agentId!), enabled: !!agentId })
export const useTodos = (agentId: string | undefined) => useQuery({ queryKey: keys.todos(agentId ?? ''), queryFn: () => api.todos(agentId!), enabled: !!agentId })
export const useApprovals = (agentId: string | undefined) => useQuery({ queryKey: keys.approvals(agentId ?? ''), queryFn: () => api.approvals(agentId!), enabled: !!agentId })

export const useConnectors = () => useQuery({ queryKey: keys.connectors, queryFn: api.connectors })
/**
 * Connectors being removed right now. The server announces the change before the DELETE answers, and
 * refetching the open page then would only 404: keep what's shown until the page is left.
 */
export const removingConnectors = new Set<string>()
export const useConnector = (id: string) => {
  const qc = useQueryClient()
  return useQuery({
    queryKey: keys.connector(id),
    queryFn: () => {
      const shown = qc.getQueryData<ConnectorDetail>(keys.connector(id))
      return removingConnectors.has(id) && shown ? shown : api.connector(id)
    },
    // progress also arrives as connectors.changed; this covers a missed event while it sets up
    refetchInterval: (q) => (q.state.data?.install?.state === 'installing' || q.state.data?.connect?.state === 'waiting' ? 3_000 : false),
  })
}
export const useBrains = () => useQuery({ queryKey: keys.brains, queryFn: api.brains })
export const useComputer = (refetchInterval?: number) => useQuery({ queryKey: keys.computer, queryFn: api.computer, refetchInterval })
export const useComputerHealth = (refetchInterval?: number) => useQuery({ queryKey: keys.computerHealth, queryFn: api.computerHealth, refetchInterval })
export const useFileRoots = () => useQuery({ queryKey: keys.fileRoots, queryFn: api.fileRoots })
export const useFiles = (path: string) => useQuery({ queryKey: keys.files(path), queryFn: () => api.files(path) })
export const useAgentSees = (id: string | undefined, enabled = true) => useQuery({ queryKey: keys.agentSees(id ?? ''), queryFn: () => api.agentSees(id!), enabled: !!id && enabled })
export const useMemory = (agentId: string | undefined) => useQuery({ queryKey: keys.memory(agentId ?? ''), queryFn: () => api.memory(agentId!), enabled: !!agentId })

/** Put a fresh copy of one connector everywhere it shows (the list, its page, setup). */
export function storeConnector(qc: QueryClient, info: ConnectorInfo | ConnectorDetail) {
  qc.setQueryData(keys.connectors, (list: ConnectorInfo[] | undefined) => {
    if (!list) return list
    const { settings: _s, setupHint: _h, tools: _t, toolsKnown: _k, transport: _tr, ...plain } = info as ConnectorDetail
    return list.some((c) => c.id === info.id) ? list.map((c) => (c.id === info.id ? { ...c, ...plain } : c)) : [...list, plain]
  })
  if ('tools' in info) qc.setQueryData(keys.connector(info.id), info)
  else qc.setQueryData(keys.connector(info.id), (d: ConnectorDetail | undefined) => (d ? { ...d, ...info } : d))
  void qc.invalidateQueries({ queryKey: keys.setup })
}

/** Set up: start the one-time download of a connector's helper (the page then follows `install`). */
export function useConnectorInstall() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => api.installConnector(id),
    onSuccess: (detail) => storeConnector(qc, detail),
  })
}

/** Connect: ask in the app itself, or stop waiting for the answer (the page then follows `connect`). */
export function useConnectorConnect() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, cancel }: { id: string; cancel?: boolean }) => (cancel ? api.cancelConnect(id) : api.connectConnector(id)),
    onSuccess: (detail) => storeConnector(qc, detail),
  })
}

export function useConnectorToggle() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.setConnectorEnabled(id, enabled),
    onSuccess: (info) => storeConnector(qc, info),
  })
}
