// Plugins as the owner sees them: what one line says about each, what there is to press, and who may use it.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { Agent, ConnectorDetail, ConnectorInfo, ConnectorTool, PluginInfo, ToolEffect, ToolPolicy } from '@shared/types'
import { api, humanError } from './api'
import { host } from './host'
import { keys, storeConnector, useConnectors } from './queries'

/** connected, or the owner's own: the rest can be had */
export const isYours = (c: ConnectorInfo) => c.custom || c.state !== 'disabled'
export const isBroken = (c: ConnectorInfo) => c.state === 'needs_setup' || c.state === 'error'
/** signed out, broken, stopped, about to end, or a new version waits for a yes */
export const needsYou = (c: ConnectorInfo) => isBroken(c) || !!c.update || (isYours(c) && !!c.link?.fix)

/** What's wrong, or as whom: "sam@proton.me · 3 calendars" */
export function lineOf(c: ConnectorInfo): string {
  if (c.state === 'disabled') return c.custom ? 'Off' : c.description
  if (c.state === 'starting') return 'Starting…'
  if (isBroken(c)) return c.stateDetail ?? 'Not working right now'
  if (c.link?.fix && c.stateDetail) return c.stateDetail
  if (c.update?.[0]) return c.update[0]
  return [c.link?.account, c.link?.extra].filter(Boolean).join(' · ') || 'Connected'
}

/** what there is to press on its row. see: more than a button can say is on its page */
export interface Todo {
  kind: 'connect' | 'open' | 'check' | 'see'
  label: string
}
export function todoOf(c: ConnectorInfo): Todo | null {
  if (!isYours(c)) return { kind: 'connect', label: 'Connect' }
  const fix = c.link?.fix
  if (fix) return fix.kind === 'disconnect' ? null : { kind: fix.kind, label: fix.label }
  if (isBroken(c)) return { kind: 'check', label: 'Try again' }
  return c.update ? { kind: 'see', label: 'Review' } : null
}

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** every word is somewhere in its name, its line, its category or its maker's name */
export function found(query: string, p: Pick<PluginInfo, 'name' | 'description'> & Partial<Pick<PluginInfo, 'category' | 'by'>>): boolean {
  const text = plain(`${p.name} ${p.description} ${p.category ?? ''} ${p.by ?? ''}`)
  return plain(query)
    .split(/\s+/)
    .every((word) => text.includes(word))
}

/**
 * The order things are shown in stays while they are looked at: what's put right stays where it is. `was`: as it was shown;
 * `now`: as it would be from new. What wasn't there comes after the one it follows in `now`.
 */
export function steady(was: readonly string[], now: readonly string[]): string[] {
  const there = new Set(now)
  const out = was.filter((id) => there.has(id))
  const shown = new Set(out)
  for (const [i, id] of now.entries()) if (!shown.has(id)) out.splice(i === 0 ? 0 : out.indexOf(now[i - 1]!) + 1, 0, id)
  return out
}

/** "Tides can now delete places", and what else it can do from then on */
export const updateSays = (name: string, [first = '', ...rest]: string[]) => [`${name} ${first.includes(' now ') ? '' : 'now '}${first.charAt(0).toLowerCase()}${first.slice(1)}`, ...rest]

// ── tools ─────────────────────────────────────────────────────────────────────────────────────

export interface ToolGroup {
  id: 'read' | 'write' | 'act'
  title: string
  tools: ConnectorTool[]
}

const ACTS: [ToolEffect, string][] = [
  ['external', 'sends'],
  ['money', 'pays'],
  ['destructive', 'deletes'],
]

/** What it can do, by what happens then: looks up; changes; sends, pays, deletes */
export function toolGroups(tools: ConnectorTool[]): ToolGroup[] {
  const of = (...effects: ToolEffect[]) => tools.filter((t) => effects.includes(t.effect))
  const acts = ACTS.filter(([e]) => of(e).length).map(([, word]) => word)
  const title = acts.join(', ').replace(/, (\w+)$/, ' and $1')
  const groups: ToolGroup[] = [
    { id: 'read', title: 'Looks things up', tools: of('read') },
    { id: 'write', title: 'Changes things', tools: of('write') },
    // in the order of the words
    { id: 'act', title: title.charAt(0).toUpperCase() + title.slice(1), tools: ACTS.flatMap(([e]) => of(e)) },
  ]
  return groups.filter((g) => g.tools.length)
}

/** what most of them are set to */
export function policyOf(tools: ConnectorTool[]): ToolPolicy {
  const count = (p: ToolPolicy) => tools.filter((t) => t.policy === p).length
  return (['default', 'ask', 'allow', 'off'] as const).reduce((best, p) => (count(p) > count(best) ? p : best))
}

/** it could do real harm without asking first */
export const isRisky = (t: ConnectorTool) => t.effect === 'money' || t.effect === 'destructive'

// ── hooks ─────────────────────────────────────────────────────────────────────────────────────

/** what can be had and isn't connected */
export const usePlugins = () => useQuery({ queryKey: keys.plugins, queryFn: api.plugins })

/** One of them is signed out, broken, stopped, or waits for a yes: the dot beside Plugins. */
export const usePluginsNeedYou = (): boolean => !!useConnectors().data?.some(needsYou)

/** Who may use it: shown at once, and back if it didn't get there. */
export function useGive(id: string) {
  const qc = useQueryClient()
  const put = (agentId: string, connectors: (was: string[]) => string[]) =>
    qc.setQueryData(keys.agents, (list: Agent[] | undefined) => list?.map((a) => (a.id === agentId ? { ...a, connectors: connectors(a.connectors) } : a)))
  const change = (on: boolean) => (was: string[]) => (on ? [...new Set([...was, id])].sort() : was.filter((x) => x !== id))
  return useMutation({
    // one after the other: each sends the whole list
    scope: { id: 'give' },
    mutationFn: async ({ agentId, on }: { agentId: string; on: boolean }) => {
      const { agent } = await api.agent(agentId)
      return api.updateAgent(agentId, { connectors: change(on)(agent.connectors) })
    },
    onMutate: async ({ agentId, on }) => {
      await qc.cancelQueries({ queryKey: keys.agents })
      put(agentId, change(on))
    },
    onSuccess: (detail, { agentId }) => {
      qc.setQueryData(keys.agent(agentId), detail)
      put(agentId, () => detail.agent.connectors)
    },
    onError: (e, { agentId, on }) => {
      put(agentId, change(!on))
      host.error(humanError(e))
    },
  }).mutate
}

/** Whether it works now; `open`: its app is opened first, and waited for. */
export function useCheck(c: ConnectorInfo): { check: (open?: boolean) => Promise<void>; checking: boolean } {
  const qc = useQueryClient()
  const [checking, setChecking] = useState(false)
  const check = async (open = false) => {
    setChecking(true)
    try {
      if (open) await api.openConnectorApp(c.id)
      for (let i = 0; i < (open ? 6 : 1); i++) {
        if (open) await new Promise((r) => setTimeout(r, 2_000))
        const now = await api.checkConnector(c.id)
        storeConnector(qc, now)
        if (!isBroken(now)) return
      }
      void qc.invalidateQueries({ queryKey: keys.connector(c.id) })
    } catch (e) {
      host.error(humanError(e))
    } finally {
      setChecking(false)
    }
  }
  return { check, checking }
}

/** Disconnected here all the same when the service didn't hear it. */
export function useDisconnect(id: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => api.disconnectConnector(id),
    onSuccess: (c) => storeConnector(qc, c),
    onSettled: () => void qc.invalidateQueries({ queryKey: keys.connectors }),
  })
}

export function useTakeUpdate(c: ConnectorDetail) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => api.updatePlugin(c.id, c.update ?? []),
    onSuccess: (now) => storeConnector(qc, now),
    onError: (e) => {
      host.error(humanError(e))
      void qc.invalidateQueries({ queryKey: keys.connector(c.id) })
    },
  })
}

/** When these tools ask first: shown at once. */
export function useToolPolicy(id: string) {
  const qc = useQueryClient()
  const key = keys.connector(id)
  return useMutation({
    scope: { id: `tools ${id}` },
    mutationFn: ({ tools, policy }: { tools: string[]; policy: ToolPolicy }) => api.setToolPolicy(id, tools, policy),
    onMutate: async ({ tools, policy }) => {
      await qc.cancelQueries({ queryKey: key })
      const before = qc.getQueryData<ConnectorDetail>(key)
      qc.setQueryData<ConnectorDetail>(key, (d) => d && { ...d, tools: d.tools.map((t) => (tools.includes(t.name) ? { ...t, policy } : t)) })
      return before
    },
    onSuccess: (c) => storeConnector(qc, c),
    onError: (e, _, before) => {
      if (before) qc.setQueryData(key, before)
      host.error(humanError(e))
    },
  }).mutate
}
