// Typed client for the HTTP contract in src/shared/api.ts. The only place igor's apps talk to the server.
import type {
  AgentAvatarOption,
  AgentDetail,
  AgentSees,
  BrainLogin,
  ComputerHealth,
  FileContent,
  FileEntry,
  FileHistory,
  FileListing,
  FileRootInfo,
  MatrixSetup,
  CreateAgentInput,
  MessagesPage,
  NewMemoryFile,
  NewTodo,
  OwnerProfileInput,
  PhonePush,
  PostMessageInput,
  ReactionInput,
  TodoPatch,
  UpdateAgentInput,
  UploadedFile,
} from '@shared/api'
import type {
  Agent,
  AgentUpdates,
  Approval,
  BackupPlace,
  BackupStatus,
  BrainId,
  BrainStatus,
  CommandStatus,
  ComputerStatus,
  ConnectorDetail,
  ConnectorInfo,
  ConnectorTestResult,
  CustomTransport,
  FoundBackup,
  MatrixAccount,
  MemoryFile,
  Message,
  NewConnector,
  OwnerProfile,
  Phone,
  PluginInfo,
  RemoteAccess,
  Schedule,
  SearchResult,
  ServiceStatus,
  Takeover,
  Thread,
  Todo,
  ToolPolicy,
  Watch,
  VoiceNotes,
  WebAccess,
  WebAccessCheck,
} from '@shared/types'
import type { Ring, Ringtone, RingWord } from '@shared/ring'
import type { VoiceStatus } from '@shared/voice'
import { host } from './host'
import { ApiError, send, unreachable } from './send'

export { ApiError, isUnreachable } from './send'

/** where a path of igor's is, for pictures, files and links */
export const apiUrl = (path: string) => host.address + path

const DEFAULT_TIMEOUT = 20_000

/** Turn whatever the server or the network said into one human sentence. */
async function errorFrom(res: Response): Promise<ApiError> {
  let detail = ''
  let body: unknown
  try {
    const text = await res.text()
    try {
      const json = JSON.parse(text) as { error?: unknown; message?: unknown }
      body = json
      const m = json.error ?? json.message
      detail = typeof m === 'string' ? m : ''
    } catch {
      detail = text.length < 200 && !text.trimStart().startsWith('<') ? text : ''
    }
  } catch {
    // ignore
  }
  // whatever stands before igor answers for it: igor's own errors are always JSON
  if (res.status >= 502 && body === undefined) return unreachable()
  if (!detail) {
    if (res.status === 404) detail = 'That doesn’t exist anymore.'
    else if (res.status === 413) detail = 'That file is too big.'
    else detail = `Something went wrong (${res.status}).`
  }
  return new ApiError(detail, res.status, body)
}

interface RequestOptions {
  method?: string
  body?: unknown
  form?: FormData
  timeout?: number
  signal?: AbortSignal
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const ctrl = new AbortController()
  const timeout = setTimeout(() => ctrl.abort(), opts.timeout ?? DEFAULT_TIMEOUT)
  const onAbort = () => ctrl.abort(opts.signal?.reason)
  opts.signal?.addEventListener('abort', onAbort, { once: true })
  let res: Response
  try {
    res = await send(path, {
      method: opts.method ?? (opts.body !== undefined || opts.form ? 'POST' : 'GET'),
      headers: opts.body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      signal: ctrl.signal,
    })
  } catch (e) {
    if (opts.signal?.aborted || e instanceof ApiError) throw e
    if (ctrl.signal.aborted) throw new ApiError('igor took too long to answer. Try again in a moment.', 408)
    throw unreachable()
  } finally {
    clearTimeout(timeout)
    opts.signal?.removeEventListener('abort', onAbort)
  }
  if (!res.ok) throw await errorFrom(res)
  if (res.status === 204) return undefined as T
  if (!res.headers.get('content-type')?.includes('json')) throw unreachable() // a page: that isn't igor
  return (await res.json()) as T
}

const q = (params: Record<string, string | number | undefined | null>) => {
  const s = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v))
  const str = s.toString()
  return str ? `?${str}` : ''
}

const enc = encodeURIComponent

/** For what this device makes and igor keeps: sent twice, it's there once. An assistant calls a message by how its id begins, so that isn't the time. */
export const newId = () => `${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`

export const api = {
  timezones: () => request<string[]>('/api/timezones'),
  getProfile: () => request<OwnerProfile | null>('/api/profile'),
  putProfile: (input: OwnerProfileInput) => request<OwnerProfile>('/api/profile', { method: 'PUT', body: input }),

  agents: () => request<Agent[]>('/api/agents'),
  agent: (id: string) => request<AgentDetail>(`/api/agents/${enc(id)}`),
  createAgent: (input: CreateAgentInput) => request<Agent>('/api/agents', { body: input, timeout: 60_000 }),
  agentAvatars: (id: string) => request<AgentAvatarOption[]>(`/api/agents/${enc(id)}/avatars`),
  orderAgents: (order: string[]) => request<Agent[]>('/api/agents', { method: 'PATCH', body: { order } }),
  updateAgent: (id: string, input: UpdateAgentInput) => request<AgentDetail>(`/api/agents/${enc(id)}`, { method: 'PATCH', body: input }),
  deleteAgent: (id: string) => request<{ ok: true }>(`/api/agents/${enc(id)}`, { method: 'DELETE' }),
  /** `of`: the runs of one schedule or watch */
  tasks: (agentId: string, of?: string) => request<Thread[]>(`/api/agents/${enc(agentId)}/tasks${q({ of })}`),
  schedules: (agentId: string) => request<Schedule[]>(`/api/agents/${enc(agentId)}/schedules`),
  watches: (agentId: string) => request<Watch[]>(`/api/agents/${enc(agentId)}/watches`),
  todos: (agentId: string) => request<Todo[]>(`/api/agents/${enc(agentId)}/todos`),
  deleteSchedule: (id: string) => request<{ ok: true }>(`/api/schedules/${enc(id)}`, { method: 'DELETE' }),
  /** off: paused. on: again, after a pause or a delete */
  setSchedule: (id: string, on: boolean) => request<Schedule>(`/api/schedules/${enc(id)}`, { method: 'PATCH', body: { on } }),
  runSchedule: (id: string) => request<{ threadId: string }>(`/api/schedules/${enc(id)}/run`, { method: 'POST' }),
  deleteWatch: (id: string) => request<{ ok: true }>(`/api/watches/${enc(id)}`, { method: 'DELETE' }),
  restoreWatch: (id: string) => request<Watch>(`/api/watches/${enc(id)}`, { method: 'PATCH', body: { on: true } }),
  addTodo: (agentId: string, todo: NewTodo) => request<Todo>(`/api/agents/${enc(agentId)}/todos`, { body: todo }),
  updateTodo: (id: string, patch: TodoPatch) => request<Todo>(`/api/todos/${enc(id)}`, { method: 'PATCH', body: patch }),
  deleteTodo: (id: string) => request<{ ok: true }>(`/api/todos/${enc(id)}`, { method: 'DELETE' }),

  thread: (id: string) => request<Thread>(`/api/threads/${enc(id)}`),
  /** the newest ones; or before or after a time, or around a message */
  messages: (threadId: string, opts: { before?: string; after?: string; around?: string; limit?: number } = {}) => request<MessagesPage>(`/api/threads/${enc(threadId)}/messages${q(opts)}`),
  /** what a task wrote to the owner in other chats */
  sent: (threadId: string) => request<Message[]>(`/api/threads/${enc(threadId)}/sent`),
  /** the owner has seen it up to then */
  markRead: (threadId: string, at: string) => request<{ ok: true }>(`/api/threads/${enc(threadId)}/read`, { body: { at } }),
  retry: (threadId: string) => request<{ ok: true }>(`/api/threads/${enc(threadId)}/retry`, { method: 'POST' }),
  search: (query: string, after?: string, signal?: AbortSignal) => request<SearchResult>(`/api/search${q({ q: query, after })}`, { signal }),
  postMessage: (threadId: string, input: PostMessageInput) => request<Message>(`/api/threads/${enc(threadId)}/messages`, { body: input }),
  react: (threadId: string, messageId: string, input: ReactionInput) => request<Message>(`/api/threads/${enc(threadId)}/messages/${enc(messageId)}/reaction`, { method: 'PUT', body: input }),
  interrupt: (threadId: string) => request<{ ok: true }>(`/api/threads/${enc(threadId)}/interrupt`, { method: 'POST' }),
  streamPath: (threadId: string, after: number) => `/api/threads/${enc(threadId)}/stream${q({ after })}`,

  uploadFile: (file: File | Blob, name?: string, signal?: AbortSignal) => {
    const form = new FormData()
    form.append('file', file, name ?? (file instanceof File ? file.name : 'file'))
    // a phone can't put every letter in the name of a part
    if (name) form.append('name', name)
    // a phone's line may be slow: this many bytes in a millisecond is the least
    return request<UploadedFile>('/api/files', { form, timeout: 60_000 + file.size / 40, signal })
  },
  fileUrl: (id: string) => apiUrl(`/api/files/${enc(id)}`),
  voiceNotes: () => request<VoiceNotes>('/api/voice-notes'),
  setVoiceKey: (key: string) => request<VoiceNotes>('/api/voice-notes', { method: 'PUT', body: { key }, timeout: 30_000 }),
  voice: () => request<VoiceStatus>('/api/voice'),
  turnOnVoice: () => request<VoiceStatus>('/api/voice', { method: 'POST' }),
  turnOffVoice: () => request<VoiceStatus>('/api/voice', { method: 'DELETE', timeout: 60_000 }),
  setMultilingual: (multilingual: boolean) => request<VoiceStatus>('/api/voice', { method: 'PUT', body: { multilingual } }),
  setVoice: (voice: string) => request<VoiceStatus>('/api/voice', { method: 'PUT', body: { voice } }),
  setRingtone: (ringtone: Ringtone) => request<VoiceStatus>('/api/voice', { method: 'PUT', body: { ringtone } }),
  /** who calls right now */
  ring: () => request<Ring | null>('/api/voice/ring'),
  ringSaid: (id: string, did: RingWord) => request<{ ok: true; ms: number }>(`/api/voice/ring/${enc(id)}`, { method: 'POST', body: { did } }),
  voiceSampleUrl: (id: string) => apiUrl(`/api/voice/sample/${id}`),
  transcribe: (audio: Blob, name = 'voice-note.webm', signal?: AbortSignal) => {
    const form = new FormData()
    form.append('file', audio, name)
    return request<{ text: string }>('/api/transcribe', { form, timeout: 90_000 + audio.size / 40, signal })
  },

  approvals: (agentId: string) => request<Approval[]>(`/api/approvals${q({ agentId })}`),
  /** `always`: yes, and this tool doesn't ask again */
  resolveApproval: (id: string, approved: boolean, always?: boolean) => request<Approval>(`/api/approvals/${enc(id)}`, { body: { approved, always } }),

  connectors: () => request<ConnectorInfo[]>('/api/connectors'),
  plugins: () => request<PluginInfo[]>('/api/plugins'),
  setConnectorEnabled: (id: string, enabled: boolean) => request<ConnectorDetail>(`/api/connectors/${enc(id)}`, { method: 'PATCH', body: { enabled } }),
  connectConnector: (id: string) => request<ConnectorDetail>(`/api/connectors/${enc(id)}/connect`, { method: 'POST', timeout: 30_000 }),
  answerConnect: (id: string, n: number, values: Record<string, string>) => request<ConnectorDetail>(`/api/connectors/${enc(id)}/connect/answer`, { body: { n, values }, timeout: 30_000 }),
  actConnect: (id: string, n: number) => request<ConnectorDetail>(`/api/connectors/${enc(id)}/connect/act`, { body: { n }, timeout: 45_000 }),
  cancelConnect: (id: string) => request<ConnectorDetail>(`/api/connectors/${enc(id)}/connect`, { method: 'DELETE', timeout: 30_000 }),
  openConnectorApp: (id: string) => request<{ ok: true }>(`/api/connectors/${enc(id)}/open`, { method: 'POST', timeout: 30_000 }),
  disconnectConnector: (id: string) => request<ConnectorDetail>(`/api/connectors/${enc(id)}/disconnect`, { method: 'POST', timeout: 75_000 }),
  checkConnector: (id: string) => request<ConnectorInfo>(`/api/connectors/${enc(id)}/check`, { method: 'POST', timeout: 45_000 }),
  connector: (id: string) => request<ConnectorDetail>(`/api/connectors/${enc(id)}`),
  updateConnector: (id: string, patch: ConnectorPatch) => request<ConnectorDetail>(`/api/connectors/${enc(id)}`, { method: 'PATCH', body: patch, timeout: 45_000 }),
  /** `update`: what it can do more, as the owner saw it */
  updatePlugin: (id: string, update: string[]) => request<ConnectorDetail>(`/api/connectors/${enc(id)}/update`, { body: { update }, timeout: 75_000 }),
  setToolPolicy: (id: string, tools: string[], policy: ToolPolicy) => request<ConnectorDetail>(`/api/connectors/${enc(id)}/tools`, { method: 'PUT', body: { tools, policy } }),
  createConnector: (body: NewConnector) => request<ConnectorDetail>('/api/connectors', { body, timeout: 45_000 }),
  /** a throwaway connection; the server gives up after 30 s, or 90 when it has to download it first */
  testConnector: (body: ConnectorTestInput) => request<ConnectorTestResult>('/api/connectors/test', { body, timeout: 100_000 }),
  deleteConnector: (id: string) => request<{ ok: true }>(`/api/connectors/${enc(id)}`, { method: 'DELETE' }),

  brains: () => request<BrainStatus[]>('/api/brains'),
  brainLogin: (id: BrainId) => request<BrainLogin | null>(`/api/brains/${id}/login`),
  // the computer may have to start first
  startBrainLogin: (id: BrainId) => request<BrainLogin>(`/api/brains/${id}/login`, { method: 'POST', timeout: 5 * 60_000 }),
  submitBrainCode: (id: BrainId, code: string) => request<BrainStatus>(`/api/brains/${id}/login/code`, { body: { code }, timeout: 100_000 }),
  cancelBrainLogin: (id: BrainId) => request<{ ok: true }>(`/api/brains/${id}/login`, { method: 'DELETE' }),
  signOutBrain: (id: BrainId) => request<BrainStatus>(`/api/brains/${id}/logout`, { method: 'POST', timeout: 75_000 }),
  saveBrainKey: (id: BrainId, key: string) => request<BrainStatus>(`/api/brains/${id}/key`, { method: 'PUT', body: { key }, timeout: 45_000 }),
  checkBrains: () => request<BrainStatus[]>('/api/brains/check', { method: 'POST', timeout: 90_000 }),
  updateBrain: (id: BrainId) => request<BrainStatus>(`/api/brains/${id}/update`, { method: 'POST', timeout: 5 * 60_000 + 15_000 }),
  rollbackBrain: (id: BrainId) => request<BrainStatus>(`/api/brains/${id}/rollback`, { method: 'POST', timeout: 5 * 60_000 + 15_000 }),
  agentUpdates: () => request<{ schedule: AgentUpdates }>('/api/brains/updates'),
  setAgentUpdates: (schedule: AgentUpdates) => request<{ schedule: AgentUpdates }>('/api/brains/updates', { method: 'PUT', body: { schedule } }),

  service: () => request<ServiceStatus>('/api/service'),
  setStartsAtLogin: (startsAtLogin: boolean) => request<ServiceStatus>('/api/service', { method: 'PATCH', body: { startsAtLogin } }),
  /** the browser of igor's own machine; only from there */
  openBrowser: () => request<{ ok: true }>('/api/service/open-browser', { method: 'POST' }),
  command: () => request<CommandStatus | null>('/api/service/command'),
  linkCommand: () => request<CommandStatus>('/api/service/command', { method: 'POST' }),
  backups: () => request<BackupStatus>('/api/backups'),
  backupPlaces: () => request<BackupPlace[]>('/api/backups/places'),
  setUpBackups: (folder: string) => request<{ status: BackupStatus; key: string | null }>('/api/backups', { method: 'PUT', body: { folder }, timeout: 60_000 }),
  turnOffBackups: () => request<BackupStatus>('/api/backups', { method: 'DELETE' }),
  backupKey: () => request<{ key: string }>('/api/backups/key', { method: 'POST' }),
  backUpNow: () => request<BackupStatus>('/api/backups/run', { method: 'POST' }),
  foundBackups: (where: string) => request<FoundBackup[]>(`/api/backups/found${where ? `?where=${encodeURIComponent(where)}` : ''}`, { timeout: 60_000 }),
  /** it is fetched (from a synced folder, maybe) and opened first */
  restoreBackup: (file: string, key?: string) => request<{ restarts: boolean }>('/api/backups/restore', { method: 'POST', body: { file, key }, timeout: 30 * 60_000 }),
  phones: () => request<Phone[]>('/api/phones'),
  addPhone: (name: string) => request<{ id: string }>('/api/phones', { body: { name } }),
  setPhonePush: (id: string, push: PhonePush | null) => request<{ ok: true }>(`/api/phones/${enc(id)}/push`, { method: 'PUT', body: push }),
  removePhone: (id: string) => request<{ ok: true }>(`/api/phones/${enc(id)}`, { method: 'DELETE' }),
  webAccess: () => request<WebAccess>('/api/web-access'),
  saveWebAccess: (remote: RemoteAccess) => request<WebAccess>('/api/web-access', { method: 'PUT', body: remote }),
  lookAtWebAccess: (remote: Omit<RemoteAccess, 'teamDomain' | 'viewAud'>) => request<RemoteAccess>('/api/web-access/look', { body: remote, timeout: 30_000 }),
  checkWebAccess: () => request<WebAccessCheck[]>('/api/web-access/check', { method: 'POST', timeout: 30_000 }),

  matrixAccounts: () => request<MatrixAccount[]>('/api/matrix/accounts'),
  matrixSetup: () => request<MatrixSetup>('/api/matrix/setup'),
  /** `origin`: where this app is, for a sign-in that comes back to it. `again`: a new sign-in for that account */
  startMatrixSetup: (origin: string, o: { again?: string; name?: string }) => request<MatrixSetup>('/api/matrix/setup', { body: { origin, ...o }, timeout: 30_000 }),
  answerMatrixSetup: (n: number, values: Record<string, string>) => request<MatrixSetup>('/api/matrix/setup/answer', { body: { n, values }, timeout: 30_000 }),
  actMatrixSetup: (n: number) => request<MatrixSetup>('/api/matrix/setup/act', { body: { n }, timeout: 45_000 }),
  stopMatrixSetup: () => request<MatrixSetup>('/api/matrix/setup', { method: 'DELETE', timeout: 30_000 }),
  inviteFromMatrix: (id: string) => request<MatrixAccount>(`/api/matrix/accounts/${enc(id)}/invite`, { method: 'POST', timeout: 45_000 }),
  removeMatrixAccount: (id: string) => request<{ ok: true }>(`/api/matrix/accounts/${enc(id)}`, { method: 'DELETE', timeout: 45_000 }),

  computer: () => request<ComputerStatus>('/api/computer'),
  startComputer: () => request<ComputerStatus>('/api/computer/start', { method: 'POST', timeout: 120_000 }),
  rollbackComputer: () => request<ComputerStatus>('/api/computer/rollback', { method: 'POST', timeout: 60_000 }),
  applyComputerVmConfig: () => request<ComputerStatus>('/api/computer/apply-vm-config', { method: 'POST', timeout: 60_000 }),
  computerHealth: () => request<ComputerHealth>('/api/computer/health', { timeout: 30_000 }),
  /** 409 { error } (why) while busy or when there's nothing to apply */
  updateComputer: () => request<ComputerStatus>('/api/computer/update', { method: 'POST', timeout: 120_000 }),
  stopSession: (session: string) => request<{ ok: true }>(`/api/computer/sessions/${enc(session)}/stop`, { method: 'POST', timeout: 30_000 }),
  stopProcess: (pid: number) => request<{ ok: true }>(`/api/computer/processes/${pid}/stop`, { method: 'POST', timeout: 30_000 }),
  clearCaches: () => request<{ freedBytes: number }>('/api/computer/caches/clear', { method: 'POST', timeout: 120_000 }),

  fileRoots: () => request<FileRootInfo[]>('/api/computer/files/roots'),
  files: (path: string) => request<FileListing>(`/api/computer/files${q({ path })}`, { timeout: 30_000 }),
  fileContent: (path: string) => request<FileContent>(`/api/computer/files/content${q({ path })}`, { timeout: 30_000 }),
  saveFile: (path: string, content: string, expectedModifiedAt?: string | null) =>
    request<FileEntry>('/api/computer/files/content', {
      method: 'PUT',
      body: { path, content, expectedModifiedAt: expectedModifiedAt ?? undefined },
      timeout: 30_000,
    }),
  fileRawUrl: (path: string, download = false) => apiUrl(`/api/computer/files/raw${q({ path, download: download ? 1 : undefined })}`),
  uploadFiles: (dir: string, files: File[], signal?: AbortSignal) => {
    const form = new FormData()
    for (const f of files) form.append('file', f, f.name)
    return request<FileEntry[]>(`/api/computer/files/upload${q({ path: dir })}`, { form, timeout: 300_000, signal })
  },
  createFile: (path: string, kind: 'file' | 'dir') => request<FileEntry>('/api/computer/files', { body: { path, kind } }),
  renameFile: (from: string, to: string) => request<FileEntry>('/api/computer/files/rename', { body: { from, to } }),
  deleteFile: (path: string) => request<{ ok: true; trashedTo: string }>(`/api/computer/files${q({ path })}`, { method: 'DELETE', timeout: 30_000 }),
  restoreFile: (path: string) => request<FileEntry>('/api/computer/files/restore', { body: { path }, timeout: 30_000 }),
  emptyTrash: (root: FileRootInfo['id']) => request<{ ok: true }>('/api/computer/files/trash/empty', { body: { root }, timeout: 60_000 }),
  fileHistory: (path: string) => request<FileHistory>(`/api/computer/files/history${q({ path })}`),
  fileDiff: (path: string, commit: string) => request<{ patch: string }>(`/api/computer/files/diff${q({ path, commit })}`),
  revertFile: (path: string, commit: string) => request<FileEntry>('/api/computer/files/revert', { body: { path, commit } }),

  agentSees: (id: string) => request<AgentSees>(`/api/agents/${enc(id)}/sees`),

  takeover: (token: string) => request<Takeover>(`/api/takeovers/${enc(token)}`),
  finishTakeover: (token: string, outcome: 'done' | 'cant', note?: string) => request<Takeover>(`/api/takeovers/${enc(token)}/done`, { body: { outcome, note } }),

  memory: (agentId: string, query?: string) => request<MemoryFile[]>(`/api/memory${q({ agentId, q: query })}`),
  memoryFile: (path: string) => request<{ path: string; content: string }>(`/api/memory/file${q({ path })}`),
  /** `was`: the text it was opened with; 409 (`body.content`) when it isn't what's there any more */
  saveMemoryFile: (path: string, content: string, was?: string) => request<MemoryFile>('/api/memory/file', { method: 'PUT', body: { path, content, was } }),
  newMemoryFile: (note: NewMemoryFile) => request<MemoryFile>('/api/memory/file', { body: note }),
  deleteMemoryFile: (path: string) => request<{ ok: true }>(`/api/memory/file${q({ path })}`, { method: 'DELETE' }),
}

/** PATCH /api/connectors/:id — name, description and transport only for connectors you added */
export interface ConnectorPatch {
  enabled?: boolean
  name?: string
  description?: string
  transport?: CustomTransport
}

/** POST /api/connectors/test: a new connector, or edits to one you added (null values = the saved ones) */
export type ConnectorTestInput = NewConnector | { id: string; transport: CustomTransport }

/** Global app events (mirrors AppEvent in src/server/bus.ts) */
export type AppEvent =
  | { type: 'agents.changed' }
  | { type: 'thread.changed'; threadId: string; agentId: string }
  | { type: 'connectors.changed' }
  | { type: 'computer.changed' }
  | { type: 'approvals.changed'; agentId: string }
  | { type: 'brains.changed' }
  | { type: 'backups.changed' }
  | { type: 'voice.changed' }
  | { type: 'ring.changed' }
  | { type: 'phones.changed' }
  /** the owner's profile or shared/USER.md changed */
  | { type: 'profile.changed' }

export function humanError(e: unknown): string {
  if (e instanceof ApiError) return e.message
  if (e instanceof Error && e.message) return e.message
  return 'Something went wrong.'
}
