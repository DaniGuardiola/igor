// igor's own backups: one a day, to a folder that outlives this Mac, each opened again before it counts.
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { BackupStatus, FoundBackup } from '@shared/types'
import { bus } from '../bus'
import { HOME, IS_SERVICE, paths, readSecret, settings, updateSettings, writeSecret } from '../config'
import { getDb, kvGet, kvSet } from '../db'
import { logger } from '../log'
import { ownerTimezone } from '../owner'
import type { BackupsService, Services } from '../services'
import { BackupError, explain, nameFor, newKey, openBackup, parseName, readKey, tagOf, tooOld, WORKSPACE, WrongKeyError, writeBackup } from './archive'
import { placeOf, places } from './places'
import { prepareRestore } from './restore'

const log = logger('backups')
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const KEY = 'backup-key'
const STATE = 'backups'
const ENDING = '.tar.gz.age'
/** igor makes this one in whatever folder the owner picks */
export const FOLDER = 'igor backups'

interface State {
  last: BackupStatus['last']
  triedAt: number
  error: string | null
  /** nothing has worked since then */
  since: number
  /** the owner knows */
  told: boolean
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
    const key = readSecret(KEY)
    if (!folder || !key) return
    const scratch = path.join(paths.backups, 'now')
    const [made, check] = [path.join(scratch, 'made'), path.join(scratch, 'check')]
    const file = path.join(folder, nameFor(key, new Date()))
    const partial = `${file}.partial`
    try {
      fs.rmSync(scratch, { recursive: true, force: true })
      for (const dir of [made, check]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      // not made again here: an empty folder where a disk should be would fill this Mac's
      await fs.promises.access(folder)
      await exportWorkspace(path.join(made, WORKSPACE))
      const { said } = await writeBackup({ db: getDb(), key, file: partial, scratch: made })
      if (said) log.warn(`while making a backup: ${said}`)
      await openBackup(partial, key, check)
      await fs.promises.rename(partial, file)
      const { size } = await fs.promises.stat(file)
      save({ last: { at: new Date().toISOString(), sizeBytes: size }, error: null, since: Date.now(), told: false })
      log.info(`backed up to ${file}`)
      await clean(folder, tagOf(key)).catch((e) => log.warn("couldn't delete old backups", e))
    } catch (e) {
      save({ error: explain(e, folder).message })
      log.warn('the backup failed', e)
      await fs.promises.rm(partial, { force: true }).catch(() => {})
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true })
    }
  }

  /** old ones, and what is left of ones that were cut short; only this igor's */
  async function clean(folder: string, tag: string) {
    const names = await fs.promises.readdir(folder)
    const mine = (name: string) => parseName(name)?.tag === tag
    const unfinished = names.filter((n) => n.endsWith('.partial') && mine(n.slice(0, -'.partial'.length)))
    for (const n of [...unfinished, ...tooOld(names.filter(mine))]) await fs.promises.rm(path.join(folder, n), { force: true })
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
    const text = `No backup has worked since ${date}. ${error} ${settings().publicUrl}/settings/backups`
    s.conversation.deliver(agent.mainThreadId, { role: 'system', parts: [{ type: 'text', text }], source: 'system', push: true })
    save({ told: true })
  }

  async function check() {
    if (!settings().backups.folder || running || restoring) return
    const { last, triedAt } = state()
    if (isDue(last ? Date.parse(last.at) : 0, triedAt, Date.now())) await run()
    tell()
  }

  const absolute = (typed: string) => {
    const p = typed.trim().replace(/^~(?=\/|$)/, HOME)
    if (!path.isAbsolute(p)) throw new BackupError('Enter the whole path, like ~/Backups.')
    return path.resolve(p)
  }

  return {
    status,
    places,
    run: () => void run(),

    async setUp(typed) {
      const chosen = absolute(typed)
      const real = await fs.promises.realpath(chosen).catch((e) => Promise.reject(explain(e, chosen)))
      if (real === fs.realpathSync(paths.home) || real.startsWith(`${fs.realpathSync(paths.home)}/`)) throw new BackupError('That’s igor’s own folder. A backup belongs somewhere else.')
      const folder = path.basename(chosen) === FOLDER ? chosen : path.join(chosen, FOLDER)
      await fs.promises.mkdir(folder, { recursive: true }).catch((e) => Promise.reject(explain(e, chosen)))
      // one that is there stays: it opens the backups made so far
      const key = readSecret(KEY) ? null : newKey()
      if (key) writeSecret(KEY, key)
      updateSettings({ backups: { folder } })
      if (running) await running
      save({ error: null, since: Date.now(), told: false })
      void run()
      return { status: status(), key }
    },

    turnOff() {
      updateSettings({ backups: { folder: '' } })
      fs.rmSync(path.join(paths.secrets, KEY), { force: true })
      save(NEW)
      return status()
    },

    async found(typed) {
      const saved = settings().backups.folder
      const where = typed ? absolute(typed) : null
      const folders = where ? [where, path.join(where, FOLDER)] : [...new Set([...(saved ? [saved] : []), ...(await places()).map((p) => path.join(p.path, FOLDER))])]
      const own = readSecret(KEY)
      const files: string[] = where?.endsWith(ENDING) ? [where] : []
      for (const dir of files.length ? [] : folders) {
        const names = await fs.promises.readdir(dir).catch((e) => {
          // the one they named has to be there; the others are only guesses
          if (dir === where) throw explain(e, dir)
          return []
        })
        files.push(...names.filter((n) => n.endsWith(ENDING)).map((n) => path.join(dir, n)))
      }
      const all = await Promise.all(
        files.map(async (file): Promise<FoundBackup> => {
          const { size, mtime } = await fs.promises.stat(file).catch((e) => Promise.reject(explain(e, file)))
          const named = parseName(path.basename(file))
          return { file, place: placeOf(path.dirname(file)).name, at: (named?.at ?? mtime).toISOString(), sizeBytes: size, needsKey: !own || named?.tag !== tagOf(own) }
        }),
      )
      return all.sort((a, b) => b.at.localeCompare(a.at))
    },

    async restore(file, typed) {
      if (restoring) throw new BackupError('igor is restoring a backup already.')
      restoring = true
      try {
        if (running) await running
        const key = typed ? readKey(typed) : readSecret(KEY)
        if (!key) throw new WrongKeyError()
        await prepareRestore(absolute(file), key)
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
