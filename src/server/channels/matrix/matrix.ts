// MatrixService: runs one MatrixChannel per enabled `channel` row that has an agent and bot data.
// Attaching a bot to an agent gives it a fresh start: on its first connect for that agent the bot
// takes the agent's name and avatar and opens a new direct room with the owner (see MatrixChannel).
// Later name/avatar changes reach the bot through `agents.changed` (reconcile → syncProfile).
// A bot no agent uses is retired once (neutral name, no avatar, no rooms; see retire.ts).
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import type { MatrixAccount } from '@shared/types'
import { paths, settings } from '../../config'
import { getDb, kvDelete, kvGet, kvSet } from '../../db'
import { MATRIX_ID, ownerMatrixId } from '../../owner'
import { bus } from '../../bus'
import { logger } from '../../log'
import type { MatrixService, Services } from '../../services'
import { saveFile } from '../../files'
import { beeperMatrixId } from '../../connectors/beeper'
import { MatrixChannel, type ChannelDeps } from './channel'
import { retireBot } from './retire'
import { logout, savedToken, type AccountDeps } from './accounts'
import { MatrixAccountError } from './errors'
import { createMatrixSetup } from './setup'
import { configProblem, getChannel, listChannels, roomFor, setChannelAgent, updateChannelConfig, upsertChannel, type ChannelRow, type MatrixChannelConfig } from './store'

const log = logger('matrix')
const STOP_TIMEOUT_MS = 10_000
const RETIRE_RETRY_MS = 15 * 60_000

export function hasBotData(row: ChannelRow) {
  return !!row.config.dataDir && existsSync(path.join(row.config.dataDir, 'token'))
}

/** what a nameless draft is called where the owner sees it */
const nameOf = (agent: { name: string } | null | undefined) => (agent ? agent.name.trim() || 'New assistant' : null)

export function createMatrix(s: Services, opts: { accountDeps?: AccountDeps; beeperId?: () => string | null } = {}): MatrixService {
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
    const how = (): Pick<MatrixAccount, 'state' | 'detail'> => {
      const ch = running.get(row.id)
      if (ch) return ch.status()
      if (!row.config.ownerUserId) return { state: 'off', detail: 'Add your Matrix ID in Settings first.' }
      if (!row.enabled) return { state: 'off', detail: 'Matrix is turned off for this account.' }
      if (!hasBotData(row)) return { state: 'signed_out', detail: 'igor isn’t signed in to it.' }
      if (configProblem(row.config)) return { state: 'error', detail: configProblem(row.config) }
      if (!agent) return { state: 'ready', detail: null }
      return { state: 'off', detail: agent.setup ? 'Starts once setup is done.' : null }
    }
    return {
      id: row.id,
      userId: row.config.botUserId,
      homeserver: row.config.homeserver,
      agentId: agent ? agent.id : null,
      inUseBy: nameOf(agent),
      ...how(),
    }
  }

  /** Sign a session out and delete it. */
  async function forget(config: MatrixChannelConfig) {
    const token = await savedToken(config.dataDir)
    if (token && config.homeserver) await logout(config.homeserver.replace(/\/+$/, ''), token, opts.accountDeps?.fetch)
    // only ever delete inside igor's channels folder
    if (config.dataDir && path.resolve(config.dataDir).startsWith(path.resolve(paths.channels) + path.sep)) await rm(config.dataDir, { recursive: true, force: true })
  }

  const setup = createMatrixSetup({
    ...opts.accountDeps,
    accounts: () => listChannels(getDb()).map(account),
    config: (id) => getChannel(getDb(), id)?.config ?? null,
    async guess() {
      const id = (opts.beeperId ?? beeperMatrixId)() ?? ''
      return MATRIX_ID.test(id) ? id : null
    },
    async save({ id, userId, homeserver, dataDir }, instead) {
      const old = instead ? getChannel(getDb(), instead) : null
      if (old) updateChannelConfig(getDb(), old.id, { homeserver, dataDir })
      else upsertChannel(getDb(), { id, config: { homeserver, botUserId: userId, ownerUserId: ownerMatrixId() ?? '', roomId: '', dataDir } })
      log.info(`${old ? 'signed in again to' : 'added'} Matrix account ${userId}`)
      await reconcile()
      if (old) await forget(old.config)
      return old?.id ?? id
    },
  })

  async function stopChannel(ch: MatrixChannel) {
    let t: ReturnType<typeof setTimeout> | undefined
    await Promise.race([ch.stop(), new Promise<void>((r) => (t = setTimeout(r, STOP_TIMEOUT_MS)))]).catch((e) => log.error(`${ch.id}: stop failed`, e))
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
      await Promise.race([setup.stop(), new Promise<void>((r) => setTimeout(r, STOP_TIMEOUT_MS).unref())])
      await queue
      const all = [...running.values()]
      running.clear()
      await Promise.allSettled(all.map(stopChannel))
    },

    status(agentId) {
      const row = listChannels(getDb()).find((r) => r.agentId === agentId)
      if (!row) return null
      const { state, detail } = account(row)
      return { botUserId: row.config.botUserId, roomId: roomFor(row.config, row.agentId), state, detail }
    },

    send: (o) => byAgent(o.agentId)?.sendMessage(o),

    accounts() {
      return listChannels(getDb()).map(account)
    },

    setup,

    async invite(id) {
      const ch = running.get(id)
      if (!ch || ch.status().state !== 'left') throw new MatrixAccountError('There’s nobody to invite right now.', 409)
      try {
        await ch.inviteOwner()
      } catch (e) {
        log.warn(`${id}: inviting the owner again failed`, e)
        throw new MatrixAccountError('The invite didn’t go out. Try again.')
      }
      return account(getChannel(getDb(), id)!)
    },

    async removeAccount(id) {
      const row = getChannel(getDb(), id)
      if (!row) throw new MatrixAccountError('Matrix account not found.')
      getDb().prepare("DELETE FROM channel WHERE kind = 'matrix' AND id = ?").run(id)
      await reconcile() // stops it if it was running
      // a neutral face and no rooms left behind in the owner's Matrix app, then sign out
      await retireBot(row.config, opts.accountDeps?.fetch).catch((e) => log.debug(`${id}: couldn't reset the profile before removal`, e))
      await forget(row.config)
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
      if (!row) throw new MatrixAccountError('That Matrix account isn’t there any more.', 409)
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
