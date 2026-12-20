// igor's own backups: one a day, to a folder that outlives this Mac, each opened again before it counts.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { ActionPart, BackupStatus } from '@shared/types'
import { bus } from '../bus'
import { IS_SERVICE, paths, readSecret, settings, updateSettings, writeSecret } from '../config'
import { getDb, kvGet, kvSet } from '../db'
import { logger } from '../log'
import { ownerTimezone } from '../owner'
import type { BackupsService, Services } from '../services'
import { BackupError, explain, missingFrom, nameFor, newKey, openBackup, parseName, readKey, short, tagOf, tooOld, WORKSPACE, WrongKeyError, writeBackup } from './archive'
import { FOLDER, found, KEY, placeOf, places, wholePath } from './places'
import { prepareRestore } from './restore'

const log = logger('backups')
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const STATE = 'backups'

interface State {
  last: BackupStatus['last']
  triedAt: number
  error: string | null
  /** nothing has worked since then */
  since: number
  /** the owner knows */
  told: boolean
}
/** also when a folder in it, from an assistant, is closed to everybody */
async function discard(dir: string) {
  if (fs.existsSync(dir)) await promisify(execFile)('chmod', ['-R', 'u+rwx', dir]).catch(() => {})
  fs.rmSync(dir, { recursive: true, force: true })
}

const NEW: State = { last: null, triedAt: 0, error: null, since: 0, told: false }

/** A new day, for a backup, begins at three in the morning. One that failed is tried again every hour. */
export function isDue(last: number, tried: number, now: number): boolean {
  const day = (t: number) => new Date(t - 3 * HOUR).toDateString()
  return day(last) !== day(now) && now - tried >= HOUR
}

export function createBackups(s: Services): BackupsService {
  const state = (): State => ({ ...NEW, ...kvGet<State>(STATE) })
  const save = (patch: Partial<State>) => {
    kvSet(STATE, { ...state(), ...patch })
    bus.publish({ type: 'backups.changed' })
  }
  let running: Promise<void> | null = null
  let restoring = false

  const status = (): BackupStatus => {
    const { folder } = settings().backups
    const { last, error } = state()
    return { folder: folder ? { path: folder, ...placeOf(folder) } : null, running: running !== null, last, error }
  }

  /** The assistants' working folders. Their computer isn't always on, and the rest is worth having without them. */
  async function exportWorkspace(to: string) {
    // a restored one that isn't in the computer yet goes in as it is
    if (fs.existsSync(path.join(paths.home, WORKSPACE))) return
    if ((await s.computer.status()).state !== 'running') return
    try {
      const { body } = await s.computer.panels.files.openTar('workspace')
      await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), fs.createWriteStream(to, { mode: 0o600 }))
    } catch (e) {
      log.warn('a backup without the assistants’ working folders', e)
      fs.rmSync(to, { force: true })
    }
  }

  async function make() {
    const { folder } = settings().backups
    if (!folder) return
    const key = readSecret(KEY)
    if (!key) return save({ error: 'igor’s copy of the recovery key is gone. Turn backups off and on again.' })
    const scratch = path.join(paths.backups, 'now')
    const [made, check] = [path.join(scratch, 'made'), path.join(scratch, 'check')]
    const file = path.join(folder, nameFor(key, new Date()))
    const partial = `${file}.partial`
    try {
      await discard(scratch)
      for (const dir of [made, check]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      // not made again here: an empty folder where a disk should be would fill this Mac's
      await fs.promises.access(folder)
      await exportWorkspace(path.join(made, WORKSPACE))
      const { said, files } = await writeBackup({ db: getDb(), key, file: partial, scratch: made })
      if (said) log.warn(`while making a backup: ${said}`)
      await openBackup(partial, key, check)
      const missing = missingFrom(check, files)
      await fs.promises.rename(partial, file)
      const { size } = await fs.promises.stat(file)
      const last = { at: new Date().toISOString(), sizeBytes: size }
      if (missing.length) {
        log.warn(`the backup is without ${missing.length} file(s): ${missing.slice(0, 20).join(', ')}`)
        save({
          last,
          error: `igor can’t read ${short(path.join(paths.home, missing[0]!))}${missing.length > 1 ? ` and ${missing.length - 1} more` : ''}, so the last backup is without ${missing.length > 1 ? 'them' : 'it'}.`,
        })
      } else {
        save({ last, error: null, since: Date.now(), told: false })
        log.info(`backed up to ${file}`)
      }
      await clean(folder, tagOf(key)).catch((e) => log.warn("couldn't delete old backups", e))
    } catch (e) {
      save({ error: explain(e, folder).message })
      log.warn('the backup failed', e)
      await fs.promises.rm(partial, { force: true }).catch(() => {})
    } finally {
      await discard(scratch)
    }
  }

  /** old ones, and what is left of ones that were cut short; only this igor's, and never the last one that has everything */
  async function clean(folder: string, tag: string) {
    const names = await fs.promises.readdir(folder)
    const mine = (name: string) => parseName(name)?.tag === tag
    const unfinished = names.filter((n) => n.endsWith('.partial') && mine(n.slice(0, -'.partial'.length)))
    const { since } = state()
    const complete = names
      .filter((n) => mine(n) && parseName(n)!.at.getTime() <= since)
      .sort()
      .at(-1)
    for (const n of [...unfinished, ...tooOld(names.filter(mine), Date.now()).filter((n) => n !== complete)]) await fs.promises.rm(path.join(folder, n), { force: true })
  }

  function run(): Promise<void> {
    if (running) return running
    running = make().finally(() => {
      running = null
      bus.publish({ type: 'backups.changed' })
    })
    save({ triedAt: Date.now() })
    return running
  }

  /** In a chat, so it reaches their phone: once, after three days without a backup. */
  function tell() {
    const { error, since, told } = state()
    if (!error || told || Date.now() - since < 3 * DAY) return
    const agents = s.agents.list()
    const agent = agents.find((a) => s.matrix.status(a.id)?.roomId) ?? agents[0]
    if (!agent) return
    const date = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: ownerTimezone() }).format(since)
    const card: ActionPart = { type: 'action', action: 'open_settings', target: 'backups', title: `No complete backup since ${date}`, note: error }
    s.conversation.deliver(agent.mainThreadId, { role: 'system', parts: [card], source: 'system', push: true })
    save({ told: true })
  }

  async function check() {
    if (!settings().backups.folder || running || restoring) return
    const { last, triedAt } = state()
    if (isDue(last ? Date.parse(last.at) : 0, triedAt, Date.now())) await run()
    tell()
  }

  return {
    status,
    places,
    found,
    run: () => void run(),

    async setUp(typed) {
      const chosen = wholePath(typed)
      const real = await fs.promises.realpath(chosen).catch((e) => Promise.reject(explain(e, chosen)))
      if (real === fs.realpathSync(paths.home) || real.startsWith(`${fs.realpathSync(paths.home)}/`)) throw new BackupError('That’s igor’s own folder. A backup belongs somewhere else.')
      const folder = path.basename(chosen) === FOLDER ? chosen : path.join(chosen, FOLDER)
      await fs.promises.mkdir(folder, { recursive: true }).catch((e) => Promise.reject(explain(e, chosen)))
      // one that is there stays: it opens the backups made so far
      const key = readSecret(KEY) ? null : newKey()
      if (key) writeSecret(KEY, key)
      updateSettings({ backups: { folder } })
      const start = () => {
        // with a new key, none of those before counts
        save({ ...(key ? NEW : {}), error: null, since: Date.now(), told: false })
        void run()
      }
      // the answer doesn't wait for one that is being made: it has the key, and nothing says that again
      if (running) void running.then(start)
      else start()
      return { status: status(), key }
    },

    turnOff() {
      updateSettings({ backups: { folder: '' } })
      fs.rmSync(path.join(paths.secrets, KEY), { force: true })
      save(NEW)
      return status()
    },

    key: () => readSecret(KEY),

    async restore(file, typed) {
      if (restoring) throw new BackupError('igor is restoring a backup already.')
      restoring = true
      try {
        if (running) await running
        const key = typed ? readKey(typed) : readSecret(KEY)
        if (!key) throw new WrongKeyError()
        await prepareRestore(wholePath(file), key)
      } catch (e) {
        restoring = false
        throw e
      }
      log.info(`going back to ${file}${IS_SERVICE ? '' : ': start igor again to finish it'}`)
      // after the answer is out
      setTimeout(() => s.stop({ computer: false, restart: true }), 50)
      return { restarts: IS_SERVICE }
    },

    check,

    start() {
      setInterval(() => void check().catch((e) => log.error('backups', e)), 5 * 60_000).unref()
    },
  }
}
