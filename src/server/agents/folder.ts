// An agent's files live in agents/<folder>/. The folder is fixed when the agent is made: the slug
// (its address in the web app) follows its name, but the brain's working folder and every memory
// path ("agents/<folder>/memory/…") stay where they are.
import { getDb } from '../db'

/** The agent's folder name under agents/ (the slug for agents without a stored folder). */
export function agentFolder(agent: { id?: string; slug: string }): string {
  if (agent.id) {
    try {
      const row = getDb().prepare('SELECT folder FROM agent WHERE id = ?').get(agent.id) as { folder: string | null } | undefined
      if (row?.folder) return row.folder
    } catch {
      /* no db (pure unit tests): the slug */
    }
  }
  return agent.slug
}

/**
 * Memory paths written with an agent's slug ("agents/<slug>/memory/…", how the web app names a new
 * note) point at its folder. Other paths come back unchanged.
 */
export function canonicalMemoryPath(rel: string): string {
  const m = /^agents\/([^/]+)\/(memory\/.*)$/.exec(String(rel ?? ''))
  if (!m) return rel
  try {
    const db = getDb()
    if (db.prepare('SELECT 1 FROM agent WHERE folder = ?').get(m[1])) return rel
    const row = (db.prepare('SELECT COALESCE(folder, slug) AS folder FROM agent WHERE slug = ?').get(m[1]) ??
      db.prepare('SELECT COALESCE(a.folder, a.slug) AS folder FROM agent_alias x JOIN agent a ON a.id = x.agent_id WHERE x.slug = ?').get(m[1])) as
      | { folder: string }
      | undefined
    return row ? `agents/${row.folder}/${m[2]}` : rel
  } catch {
    return rel
  }
}
