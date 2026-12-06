// Matrix rows of the `channel` table.
import type { DB } from '../../db'

export interface MatrixChannelConfig {
  homeserver: string
  botUserId: string
  /** the owner's Matrix account: the only person the bot talks to */
  ownerUserId: string
  /** the bot's direct room with the owner; only valid for the agent in `roomAgentId` */
  roomId: string
  /**
   * The agent the room in `roomId` was created for. When the bot starts for a different agent (or
   * this is unset), it opens a fresh direct room for that agent and leaves the previous one.
   */
  roomAgentId?: string
  /** absolute dir with token, crypto/, messages-checkpoint.json */
  dataDir: string
}

export interface ChannelRow {
  id: string
  agentId: string | null
  enabled: boolean
  config: MatrixChannelConfig
}

type Raw = { id: string; agent_id: string | null; enabled: number; config: string }

function parse(r: Raw): ChannelRow {
  let config: MatrixChannelConfig
  try {
    config = JSON.parse(r.config)
  } catch {
    config = {} as MatrixChannelConfig
  }
  return { id: r.id, agentId: r.agent_id, enabled: !!r.enabled, config }
}

export function listChannels(db: DB): ChannelRow[] {
  return (db.prepare("SELECT id, agent_id, enabled, config FROM channel WHERE kind = 'matrix' ORDER BY id").all() as Raw[]).map(parse)
}

export function getChannel(db: DB, id: string): ChannelRow | null {
  const r = db.prepare("SELECT id, agent_id, enabled, config FROM channel WHERE kind = 'matrix' AND id = ?").get(id) as Raw | undefined
  return r ? parse(r) : null
}

/** Attach `agentId` to channel `id` (one bot per agent: any other channel of that agent is detached). */
export function setChannelAgent(db: DB, id: string, agentId: string | null) {
  db.exec('BEGIN')
  try {
    if (agentId) db.prepare("UPDATE channel SET agent_id = NULL WHERE kind = 'matrix' AND agent_id = ? AND id != ?").run(agentId, id)
    db.prepare("UPDATE channel SET agent_id = ? WHERE kind = 'matrix' AND id = ?").run(agentId, id)
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

/** Insert if missing; on conflict refresh config but keep agent_id and enabled. Returns true if inserted. */
export function upsertChannel(db: DB, row: { id: string; config: MatrixChannelConfig; agentId?: string | null; enabled?: boolean }): boolean {
  const existing = getChannel(db, row.id)
  if (existing) {
    db.prepare('UPDATE channel SET config = ? WHERE id = ?').run(JSON.stringify({ ...existing.config, ...row.config }), row.id)
    return false
  }
  db.prepare("INSERT INTO channel (id, kind, agent_id, config, enabled) VALUES (?, 'matrix', ?, ?, ?)").run(
    row.id,
    row.agentId ?? null,
    JSON.stringify(row.config),
    row.enabled === false ? 0 : 1,
  )
  return true
}

/** Merge `patch` into channel `id`'s config; returns the stored config. */
export function updateChannelConfig(db: DB, id: string, patch: Partial<MatrixChannelConfig>): MatrixChannelConfig | null {
  const existing = getChannel(db, id)
  if (!existing) return null
  const config = { ...existing.config, ...patch }
  db.prepare("UPDATE channel SET config = ? WHERE kind = 'matrix' AND id = ?").run(JSON.stringify(config), id)
  return config
}

/** The room in `config`, if it belongs to `agentId` (otherwise a new one is opened when the bot starts). */
export function roomFor(config: Partial<MatrixChannelConfig>, agentId: string | null): string | null {
  return agentId && config.roomId && config.roomAgentId === agentId ? config.roomId : null
}

/** null if usable, else a human reason */
export function configProblem(c: Partial<MatrixChannelConfig>): string | null {
  if (!c.homeserver || !/^https:\/\/[^/?#\s]+\/?$/.test(c.homeserver)) return 'Matrix homeserver URL is missing or invalid.'
  if (!c.botUserId || !/^@[^\s:]+:\S+$/.test(c.botUserId)) return 'Matrix bot user id is missing or invalid.'
  if (!c.ownerUserId || !/^@[^\s:]+:\S+$/.test(c.ownerUserId)) return 'Matrix owner user id is missing or invalid.'
  if (c.botUserId === c.ownerUserId) return 'The Matrix bot and owner must be different accounts.'
  // no room yet is fine: the bot opens one with the owner when it starts for an agent
  if (c.roomId && !/^![^\s:]+(?::\S+)?$/.test(c.roomId)) return 'Matrix room id is invalid.'
  if (!c.dataDir) return 'Matrix data folder is not set.'
  return null
}
