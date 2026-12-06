// MatrixService: runs one MatrixChannel per enabled `channel` row that has an agent and bot data.
// Attaching a bot to an agent gives it a fresh start: on its first connect for that agent the bot
// takes the agent's name and avatar and opens a new direct room with the owner (see MatrixChannel).
// Later name/avatar changes reach the bot through `agents.changed` (reconcile → syncProfile).
// A bot no agent uses is retired once (neutral name, no avatar, no rooms; see retire.ts).
import { existsSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import type { MatrixAccount } from '@shared/types'
import { paths, settings } from '../../config'
import { getDb, kvDelete, kvGet, kvSet } from '../../db'
import { ownerMatrixId } from '../../owner'
import { bus } from '../../bus'
import { logger } from '../../log'
import type { MatrixService, Services } from '../../services'
import { saveFile } from '../../files'
import { MatrixChannel, type ChannelDeps } from './channel'
import { retireBot } from './retire'
import { logout, MatrixAccountError, signInAccount, type AddAccountDeps } from './accounts'
import { configProblem, getChannel, listChannels, roomFor, setChannelAgent, updateChannelConfig, upsertChannel, type ChannelRow } from './store'

const log = logger('matrix')
const STOP_TIMEOUT_MS = 10_000
const RETIRE_RETRY_MS = 15 * 60_000

export function hasBotData(row: ChannelRow) {
  return !!row.config.dataDir && existsSync(path.join(row.config.dataDir, 'token'))
}

/** what a nameless draft is called where the owner sees it */
const nameOf = (agent: { name: string } | null | undefined) => (agent ? agent.name.trim() || 'New assistant' : null)

export function createMatrix(s: Services, opts: { accountDeps?: Partial<AddAccountDeps> } = {}): MatrixService {
  const running = new Map<string, MatrixChannel>() // channel id → channel
  const offs: (() => void)[] = []
  let started = false
  let queue: Promise<void> = Promise.resolve()

  const deps = (): ChannelDeps => ({ s, db: getDb(), saveFile, publicUrl: () => settings().publicUrl })
  const byAgent = (agentId: string) => [...running.values()].find((c) => c.agentId === agentId)

  /** Bring running channels in line with the db (serialized). */
  const reconcile = () =>
    (queue = queue
      .then(async () => {
        if (!started) return
        const want = new Map<string, ChannelRow>()
        const idle: ChannelRow[] = []
        for (const row of listChannels(getDb())) {
          if (!row.enabled || configProblem(row.config) || !hasBotData(row)) continue
          const agent = row.agentId ? s.agents.get(row.agentId) : null
          if (agent?.setup) continue // attached to a draft: it goes live once setup is done
          if (agent) want.set(row.id, row)
          else idle.push(row)
        }
        for (const [id, ch] of running) {
          const row = want.get(id)
          if (row && row.agentId === ch.agentId && JSON.stringify(row.config) === JSON.stringify(ch.config)) continue
          running.delete(id)
          await stopChannel(ch)
        }
        // stopped first, so a retiring bot never runs at the same time
        for (const row of idle) await retire(row)
        for (const [id, row] of want) {
          if (running.has(id)) continue
          kvSet(retiredKey(id), false) // in use again: retire it once more if it's ever detached
          const agent = s.agents.get(row.agentId!)!
          const ch = new MatrixChannel(row, { id: agent.id, mainThreadId: agent.mainThreadId }, deps())
          running.set(id, ch)
          ch.start()
        }
        for (const ch of running.values()) void ch.syncProfile()
      })
      .catch((e) => log.error('matrix reconcile failed', e)))

  const retiredKey = (id: string) => `matrix.retired.${id}`

  /** Give a bot no agent uses a neutral face, once (retried on the next reconcile if it fails). */
  const retryAt = new Map<string, number>() // channel id → when a failed retire may run again
  async function retire(row: ChannelRow) {
    if (kvGet<boolean>(retiredKey(row.id)) || (retryAt.get(row.id) ?? 0) > Date.now()) return
    try {
      const { left } = await retireBot(row.config)
      // its rooms are left: a later start (for any agent) opens a fresh one
      updateChannelConfig(getDb(), row.id, { roomId: '', roomAgentId: undefined })
      kvSet(retiredKey(row.id), true)
      log.info(`${row.id}: bot not in use; reset its Matrix profile and left ${left} room(s)`)
    } catch (e) {
      retryAt.set(row.id, Date.now() + RETIRE_RETRY_MS)
      log.warn(`${row.id}: couldn't reset the unused bot's Matrix profile: ${(e as Error).message}`)
    }
  }

  /** Bring every account in line with the owner's Matrix ID (a new one gets a fresh direct room). */
  function syncOwner() {
    const want = settings().owner?.matrixUserId
    if (want === undefined) return false // never saved: accounts keep whom they talk to
    let changed = false
    for (const row of listChannels(getDb())) {
      if ((row.config.ownerUserId ?? '') === want.trim()) continue
      updateChannelConfig(getDb(), row.id, { ownerUserId: want.trim(), roomId: '', roomAgentId: undefined })
      changed = true
    }
    return changed
  }

  function account(row: ChannelRow): MatrixAccount {
    const agent = row.agentId ? s.agents.get(row.agentId) : null
    const ch = running.get(row.id)
    const st = ch?.status()
    let detail: string | null = st?.detail ?? null
    if (!ch) {
      if (!row.config.ownerUserId) detail = 'Add your Matrix ID in Settings first.'
      else if (!row.enabled) detail = 'Matrix is turned off for this account.'
      else if (!hasBotData(row)) detail = 'This account has no Matrix login yet.'
      else if (configProblem(row.config)) detail = configProblem(row.config)
      else if (agent?.setup) detail = 'Starts once setup is done.'
    }
    return {
      id: row.id,
      userId: row.config.botUserId,
      homeserver: row.config.homeserver,
      agentId: agent ? agent.id : null,
      inUseBy: nameOf(agent),
      state: st?.state ?? 'off',
      detail,
    }
  }

  async function stopChannel(ch: MatrixChannel) {
    let t: ReturnType<typeof setTimeout> | undefined
    await Promise.race([ch.stop(), new Promise<void>((r) => (t = setTimeout(r, STOP_TIMEOUT_MS)))]).catch((e) =>
      log.error(`${ch.id}: stop failed`, e),
    )
    clearTimeout(t)
  }

  return {
    async start() {
      if (started) return
      started = true
      offs.push(
        s.conversation.onOutbound((o) => byAgent(o.agentId)?.sendMessage(o)),
        s.approvals.onRequested((a) => byAgent(a.agentId)?.sendApproval(a)),
        bus.on((ev) => {
          if (ev.type === 'agents.changed') void reconcile()
          else if (ev.type === 'profile.changed') {
            if (syncOwner()) void reconcile()
          } else for (const ch of running.values()) ch.onAppEvent(ev)
        }),
      )
      syncOwner()
      await reconcile()
      const rows = listChannels(getDb())
      log.info(`matrix: ${running.size} of ${rows.length} bot(s) starting`)
    },

    async stop() {
      if (!started) return
      started = false
      for (const off of offs.splice(0)) off()
      await queue
      const all = [...running.values()]
      running.clear()
      await Promise.allSettled(all.map(stopChannel))
    },

    status(agentId) {
      const ch = byAgent(agentId)
      if (ch) return ch.status()
      const row = listChannels(getDb()).find((r) => r.agentId === agentId)
      if (!row) return null
      const detail = !row.enabled
        ? 'Matrix is turned off for this bot.'
        : (configProblem(row.config) ?? (!hasBotData(row) ? 'This bot has no Matrix login yet.' : null))
      return { botUserId: row.config.botUserId, roomId: roomFor(row.config, row.agentId), state: 'off', detail }
    },

    bots() {
      // inUseBy is the agent's name (shown to the owner), not its id
      return listChannels(getDb()).map((r) => ({
        id: r.id,
        userId: r.config.botUserId,
        inUseBy: r.agentId ? nameOf(s.agents.get(r.agentId)) : null,
      }))
    },

    accounts() {
      return listChannels(getDb()).map(account)
    },

    async addAccount(input) {
      const { id, config } = await signInAccount(input, {
        existing: () => listChannels(getDb()).map((r) => r.config.botUserId),
        ownerId: () => ownerMatrixId(),
        ...opts.accountDeps,
      })
      upsertChannel(getDb(), { id, config })
      bus.publish({ type: 'agents.changed' })
      await reconcile()
      return account(getChannel(getDb(), id)!)
    },

    async removeAccount(id) {
      const row = getChannel(getDb(), id)
      if (!row) throw new MatrixAccountError('Matrix account not found.')
      getDb().prepare("DELETE FROM channel WHERE kind = 'matrix' AND id = ?").run(id)
      await reconcile() // stops it if it was running
      const fetchImpl = opts.accountDeps?.fetch ?? fetch
      const token = (await readFile(path.join(row.config.dataDir || '/nonexistent', 'token'), 'utf8').catch(() => '')).trim()
      if (token && row.config.homeserver) {
        // a neutral face and no rooms left behind in the owner's Matrix app, then sign out
        await retireBot(row.config, fetchImpl).catch((e) => log.debug(`${id}: couldn't reset the profile before removal`, e))
        await logout(row.config.homeserver.replace(/\/+$/, ''), token, fetchImpl)
      }
      // only ever delete inside igor's channels folder
      if (row.config.dataDir && path.resolve(row.config.dataDir).startsWith(path.resolve(paths.channels) + path.sep))
        await rm(row.config.dataDir, { recursive: true, force: true })
      for (const key of [retiredKey(id), `matrix.avatar.${id}`]) kvDelete(key)
      log.info(`removed Matrix account ${row.config.botUserId}`)
      bus.publish({ type: 'agents.changed' })
    },

    async detach(agentId) {
      const rows = listChannels(getDb()).filter((r) => r.agentId === agentId)
      if (!rows.length) return
      for (const r of rows) setChannelAgent(getDb(), r.id, null)
      bus.publish({ type: 'agents.changed' })
      await reconcile()
    },

    async attach(channelId, agentId) {
      const row = getChannel(getDb(), channelId)
      if (!row) throw new Error(`Unknown Matrix bot: ${channelId}`)
      if (!s.agents.get(agentId)) throw new Error(`Unknown agent: ${agentId}`)
      // one assistant per account: taking it from another one is never silent
      if (row.agentId && row.agentId !== agentId) {
        const other = s.agents.get(row.agentId)
        throw new MatrixAccountError(`${other?.name.trim() || (other?.setup ? 'New assistant' : 'Another assistant')} already uses that Matrix account.`, 409)
      }
      setChannelAgent(getDb(), channelId, agentId)
      bus.publish({ type: 'agents.changed' })
      await reconcile()
    },
  }
}
