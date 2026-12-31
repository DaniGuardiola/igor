// T3 exposes queries and commands under the same MCP names. Only known queries are reads.
// Keep the advertised effect conservative: a call with read-only tools must not get the commands.
import type { ToolResult } from '../tools/types'

const reads = new Map([
  ['t3_pending_request', ['list', 'read']],
  ['t3_queue', ['list', 'read']],
  ['t3_thread_transfer', ['status']],
  ['t3_workflow', ['list', 'read', 'questions', 'hooks', 'store']],
])

const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
const string = (x: unknown) => (typeof x === 'string' ? x.trim() : '')
const key = (agent: string, a: Record<string, unknown>, id = a.threadId) => JSON.stringify([agent, a.environmentId, id])

// Only metadata already returned to this assistant. No additional thread reads or side effects.
export function t3Reviews() {
  const titles = new Map<string, string>()
  const questions = new Map<string, Map<string, string>>()
  function remember<T>(map: Map<string, T>, id: string, value: T) {
    map.delete(id)
    map.set(id, value)
    if (map.size > 200) map.delete(map.keys().next().value!)
  }
  function observe(name: string, args: unknown, agent: string, result: ToolResult) {
    if (!record(args) || result.isError || !['t3_thread_list', 't3_thread_read', 't3_thread_search', 't3_thread_launch', 't3_pending_request'].includes(name)) return
    for (const part of result.content) {
      if (part.type !== 'text') continue
      let data: unknown
      try {
        data = JSON.parse(part.text)
      } catch {
        continue
      }
      if (!record(data)) continue
      if (name === 't3_pending_request') {
        if (args.action !== 'read' || !Array.isArray(data.questions) || !args.requestId) continue
        const labels = new Map<string, string>()
        for (const q of data.questions) if (record(q) && string(q.id) && string(q.question)) labels.set(string(q.id), string(q.question))
        remember(questions, key(agent, args) + JSON.stringify(args.requestId), labels)
        continue
      }
      const rows = data.threads ?? data.matches ?? [data.thread ?? data]
      if (!Array.isArray(rows)) continue
      for (const row of rows) {
        if (!record(row)) continue
        const id = string(row.threadId ?? row.id)
        if (id && string(row.title)) remember(titles, key(agent, args, id), string(row.title))
      }
    }
  }
  function review(name: string, args: unknown, agent: string) {
    if (!record(args)) return
    if (typeof args.action === 'string' && reads.get(name)?.includes(args.action)) return 'read' as const
    if (name !== 't3_pending_request' || args.action !== 'respond') return
    const thread = key(agent, args)
    const title = titles.get(thread)
    const where = title ? `the T3 thread “${title}”` : string(args.threadId) ? `T3 thread ${args.threadId}` : 'the current T3 thread'
    const labels = questions.get(thread + JSON.stringify(args.requestId))
    const answers = record(args.answers) ? Object.entries(args.answers) : []
    const lines = answers.map(([id, v]) => {
      const answer = typeof v === 'string' ? v : JSON.stringify(v, null, 2)
      return `${labels?.get(id) ?? id}\nAnswer: ${answer?.trim() ? answer : '(empty)'}`
    })
    return {
      title: answers.length ? `Send ${answers.map(([, v]) => JSON.stringify(v)).join(', ')} to ${where}.` : `No answers were supplied for ${where}.`,
      detail: [
        lines.join('\n\n') || 'No answers were provided.',
        string(args.threadId) && `Thread ID: ${args.threadId}`,
        string(args.requestId) && `Request ID: ${args.requestId}`,
        string(args.environmentId) && `Environment: ${args.environmentId}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    }
  }
  return { observe, review }
}
