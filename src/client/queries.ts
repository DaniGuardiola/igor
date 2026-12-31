// Query keys and hooks for lists and metadata. The open thread's messages live in useThread, not here.
import { keepPreviousData, QueryCache, QueryClient, queryOptions, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { SEARCH_PAGE } from '@shared/api'
import type { Agent, BrainId, BrainStatus, ConnectorDetail, ConnectorInfo, OwnerProfile } from '@shared/types'
import { api, humanError, isUnreachable } from './api'
import { host } from './host'
import { saved } from './saving'
import { theirsIn } from './typed'

export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    // igor doesn't answer: what is shown is still the best there is (connection.ts says the rest)
    onError: (e, query) => {
      if (isUnreachable(e) && query.state.data !== undefined) query.setState({ status: 'success', error: null })
    },
  }),
  defaultOptions: {
    queries: {
      // the browser's "offline" is about the internet, and igor may be right here
      networkMode: 'always',
      staleTime: 15_000,
      gcTime: 5 * 60_000,
      retry: (count, err) => count < 2 && !(err instanceof Error && 'status' in err && (err as { status: number }).status === 404),
      refetchOnWindowFocus: true,
    },
    mutations: {
      networkMode: 'always',
      onError: (e) => host.error(humanError(e)),
    },
  },
})

export const keys = {
  profile: ['profile'] as const,
  timezones: ['timezones'] as const,
  agents: ['agents'] as const,
  agent: (id: string) => ['agent', id] as const,
  tasks: (agentId: string, of?: string) => (of ? (['tasks', agentId, of] as const) : (['tasks', agentId] as const)),
  schedules: (agentId: string) => ['schedules', agentId] as const,
  watches: (agentId: string) => ['watches', agentId] as const,
  todos: (agentId: string) => ['todos', agentId] as const,
  thread: (id: string) => ['thread', id] as const,
  sent: (id: string) => ['thread', id, 'sent'] as const,
  approvals: (agentId: string) => ['approvals', agentId] as const,
  search: (query: string) => ['search', query] as const,
  connectors: ['connectors'] as const,
  connector: (id: string) => ['connector', id] as const,
  plugins: ['plugins'] as const,
  brains: ['brains'] as const,
  brainLogin: (id: BrainId) => ['brainLogin', id] as const,
  agentUpdates: ['agentUpdates'] as const,
  computer: ['computer'] as const,
  computerHealth: ['computerHealth'] as const,
  fileRoots: ['fileRoots'] as const,
  files: (path: string) => ['files', path] as const,
  fileContent: (path: string) => ['fileContent', path] as const,
  fileHistory: (path: string) => ['fileHistory', path] as const,
  agentSees: (id: string) => ['agentSees', id] as const,
  takeover: (token: string) => ['takeover', token] as const,
  memory: (agentId: string, query?: string) => (query ? (['memory', agentId, query] as const) : (['memory', agentId] as const)),
  memoryFile: (path: string) => ['memoryFile', path] as const,
  avatars: (agentId: string) => ['avatars', agentId] as const,
  matrixAccounts: ['matrixAccounts'] as const,
  matrixSetup: ['matrixSetup'] as const,
  service: ['service'] as const,
  command: ['command'] as const,
  backups: ['backups'] as const,
  webAccess: ['webAccess'] as const,
  phones: ['phones'] as const,
  voiceNotes: ['voiceNotes'] as const,
  voice: ['voice'] as const,
  ring: ['ring'] as const,
}

// every header asks for them: one that comes with "can't reach igor" mustn't start the wait over
export const agentsQuery = queryOptions({ queryKey: keys.agents, queryFn: api.agents, retryOnMount: false })
export const threadQuery = (id: string) => queryOptions({ queryKey: keys.thread(id), queryFn: () => api.thread(id), staleTime: 5_000 })
export const approvalsQuery = (agentId: string) => queryOptions({ queryKey: keys.approvals(agentId), queryFn: () => api.approvals(agentId) })
/** `of`: the runs of one schedule or watch */
export const tasksQuery = (agentId: string, of?: string) => queryOptions({ queryKey: keys.tasks(agentId, of), queryFn: () => api.tasks(agentId, of) })

export const useProfile = () => useQuery({ queryKey: keys.profile, queryFn: api.getProfile })

/** All timezones igor knows, and the `current` one */
export function useTimezones(current: string): string[] {
  const { data = [] } = useQuery({ queryKey: keys.timezones, queryFn: api.timezones, staleTime: Infinity })
  return data.includes(current) ? data : [current, ...data]
}

/** Save the owner's profile and refresh everything that shows it. */
export function useSaveProfile() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: api.putProfile,
    onError: (e) => {
      // an assistant wrote in it meanwhile: the page shows what
      const about = theirsIn(e)
      if (about === null) host.error(humanError(e))
      else qc.setQueryData(keys.profile, (p: OwnerProfile | null | undefined) => p && { ...p, about })
    },
    onSuccess: (profile) => {
      qc.setQueryData(keys.profile, profile)
      // USER.md is the "about" text: the memory views show it too
      void qc.invalidateQueries({ queryKey: ['memory'] })
      void qc.invalidateQueries({ queryKey: ['memoryFile'] })
    },
  })
}

/** Settings → Show the work. Until igor says so, it isn't shown. */
export function useShowsWork(): { showsWork: boolean; setShowsWork: (on: boolean) => void } {
  const { data: profile } = useProfile()
  const qc = useQueryClient()
  const put = (showsWork: boolean) => qc.setQueryData(keys.profile, (p: OwnerProfile | null | undefined) => p && { ...p, showsWork })
  const save = useMutation({
    mutationKey: ['showsWork'],
    // one after the other, as it was switched
    scope: { id: 'showsWork' },
    mutationFn: (showsWork: boolean) => api.putProfile({ name: profile!.name, showsWork }),
    onMutate: async (showsWork) => {
      await qc.cancelQueries({ queryKey: keys.profile })
      put(showsWork)
    },
    onError: (e, showsWork) => {
      host.error(humanError(e))
      put(!showsWork)
    },
  })
  return { showsWork: !!profile?.showsWork, setShowsWork: save.mutate }
}

export const useAgents = () => useQuery(agentsQuery)

/** An assistant by its slug. `moved`: the slug is an old one (it follows the name), and this is the one it has now. */
export function useAgentBySlug(slug: string): { agent: Agent | undefined; moved: string | null; isLoading: boolean; error: unknown } {
  const q = useAgents()
  const agent = q.data?.find((a) => a.slug === slug)
  const moved = agent ? null : (q.data?.find((a) => a.previousSlugs?.includes(slug))?.slug ?? null)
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
export const useBackups = () => useQuery({ queryKey: keys.backups, queryFn: api.backups })
export const usePhones = () => useQuery({ queryKey: keys.phones, queryFn: api.phones })
export const useWebAccess = () => useQuery({ queryKey: keys.webAccess, queryFn: api.webAccess })

export const useAgentDetail = (id: string | undefined) => useQuery({ queryKey: keys.agent(id ?? ''), queryFn: () => api.agent(id!), enabled: !!id })

export const useThreadMeta = (id: string | undefined) => useQuery({ ...threadQuery(id ?? ''), enabled: !!id })

export const useTasks = (agentId: string | undefined, of?: string) => useQuery({ ...tasksQuery(agentId ?? '', of), enabled: !!agentId })
export const useSchedules = (agentId: string | undefined) =>
  useQuery({ queryKey: keys.schedules(agentId ?? ''), queryFn: () => saved(keys.schedules(agentId!)).then(() => api.schedules(agentId!)), enabled: !!agentId })
export const useWatches = (agentId: string | undefined) =>
  useQuery({ queryKey: keys.watches(agentId ?? ''), queryFn: () => saved(keys.watches(agentId!)).then(() => api.watches(agentId!)), enabled: !!agentId })
export const useTodos = (agentId: string | undefined) =>
  useQuery({ queryKey: keys.todos(agentId ?? ''), queryFn: () => saved(keys.todos(agentId!)).then(() => api.todos(agentId!)), enabled: !!agentId })
export const useApprovals = (agentId: string | undefined) => useQuery({ ...approvalsQuery(agentId ?? ''), enabled: !!agentId })

/** Messages with these words; nothing under two characters. What was found stays while the next words are looked for. */
export const useSearch = (query: string) =>
  useInfiniteQuery({
    queryKey: keys.search(query),
    queryFn: ({ signal, pageParam }) => api.search(query, pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.messages.length < SEARCH_PAGE ? undefined : last.messages.at(-1)!.messageId),
    enabled: query.length >= 2,
    placeholderData: keepPreviousData,
  })

/** what a task wrote to the owner */
export const useSent = (taskId: string) => useQuery({ queryKey: keys.sent(taskId), queryFn: () => api.sent(taskId) })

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
    // each step also arrives as connectors.changed; this covers a missed event
    refetchInterval: (q) => (q.state.data?.link?.step && q.state.data.link.step.kind !== 'failed' ? 3_000 : false),
  })
}
/** calls: whether they work here, and the voice */
export const useVoice = () => useQuery({ queryKey: keys.voice, queryFn: api.voice })
/** an assistant that calls right now */
export const useRing = () => useQuery({ queryKey: keys.ring, queryFn: api.ring })
export const useBrains = () => useQuery({ queryKey: keys.brains, queryFn: api.brains })
export const useAgentUpdates = () => useQuery({ queryKey: keys.agentUpdates, queryFn: api.agentUpdates })
export const useComputer = (refetchInterval?: number) => useQuery({ queryKey: keys.computer, queryFn: api.computer, refetchInterval })
export const useComputerHealth = (refetchInterval?: number) => useQuery({ queryKey: keys.computerHealth, queryFn: api.computerHealth, refetchInterval })
export const useFileRoots = () => useQuery({ queryKey: keys.fileRoots, queryFn: api.fileRoots })
export const useFiles = (path: string) => useQuery({ queryKey: keys.files(path), queryFn: () => api.files(path) })
export const useAgentSees = (id: string | undefined, enabled = true) => useQuery({ queryKey: keys.agentSees(id ?? ''), queryFn: () => api.agentSees(id!), enabled: !!id && enabled })
/** `query`: the ones with that in their text */
export const useMemory = (agentId: string | undefined, query?: string) =>
  useQuery({ queryKey: keys.memory(agentId ?? '', query), queryFn: () => api.memory(agentId!, query), enabled: !!agentId, placeholderData: query ? keepPreviousData : undefined })

/** Put a fresh copy of one connector everywhere it shows (the list, its page, setup). Disconnected, it's among the plugins that can be had again. */
export function storeConnector(qc: QueryClient, info: ConnectorInfo | ConnectorDetail) {
  qc.setQueryData(keys.connectors, (list: ConnectorInfo[] | undefined) => {
    if (!list) return list
    if (!info.custom && info.state === 'disabled' && !info.link?.step) return list.filter((c) => c.id !== info.id)
    const { tools: _t, toolsKnown: _k, transport: _tr, hosts: _h, ...plain } = info as ConnectorDetail
    return list.some((c) => c.id === info.id) ? list.map((c) => (c.id === info.id ? { ...c, ...plain } : c)) : [...list, plain]
  })
  if ('tools' in info) qc.setQueryData(keys.connector(info.id), info)
  else qc.setQueryData(keys.connector(info.id), (d: ConnectorDetail | undefined) => (d ? { ...d, ...info } : d))
}

/** Put a fresh copy of one provider everywhere it shows. */
export function storeBrain(qc: QueryClient, status: BrainStatus) {
  qc.setQueryData<BrainStatus[]>(keys.brains, (list) => list?.map((b) => (b.id === status.id ? status : b)))
  void qc.invalidateQueries({ queryKey: keys.brains })
}

export function useConnectorToggle() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api.setConnectorEnabled(id, enabled),
    onSuccess: (info) => storeConnector(qc, info),
  })
}
