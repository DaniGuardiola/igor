// Keeps the plugins the owner has at the version the index names, whether that's a newer or an older one. One that can do
// more than before waits for the owner's yes, one that doesn't start isn't taken, and one that was pulled is stopped.
import { more } from '@shared/plugin'
import { ConnectorInputError, errMsg } from '../connectors/common'
import { kvDelete, kvGet, kvSet } from '../db'
import { logger } from '../log'
import type { Catalogue, IndexEntry } from './catalogue'
import { tryVersion } from './def'
import { installed, type Installed } from './installed'

const log = logger('plugins')

const LOOK_EVERY = 6 * 3600_000
const BUSY_WAIT = 60_000

export interface FollowOptions {
  catalogue: Catalogue
  /** a call to it is going on */
  busy(id: string): boolean
  /** another version is in its place */
  replaced(id: string): void
  /** it was pulled, or isn't any more (null) */
  pulled(p: Installed, why: string | null): void
  /** what the catalogue has is different */
  changed(): void
}

export interface Follow {
  /** what the next version can do more, while it waits for a yes */
  waiting(id: string): string[] | null
  /** the owner's yes to what it can do more, as it was shown */
  take(id: string, lines: string[]): Promise<void>
  /** compare what the owner has with the index now */
  look(): Promise<void>
  start(): void
  stop(): void
}

/** kv: why it was pulled, once that was said */
const pulledKey = (id: string) => `connector.${id}.pulled`

export function createFollow(o: FollowOptions): Follow {
  const { catalogue } = o
  const timers = new Set<NodeJS.Timeout>()
  let off: (() => void) | null = null

  /** one after the other */
  let turn: Promise<unknown> = Promise.resolve()
  function inTurn<T>(run: () => Promise<T>): Promise<T> {
    const mine = turn.then(run)
    turn = mine.catch(() => {})
    return mine
  }

  /** the version it should be at and isn't */
  function next(id: string): { is: Installed; entry: IndexEntry; lines: string[] } | null {
    const is = installed.get(id)
    const entry = catalogue.find(id)
    if (!is || !entry || [is.sha256, is.skipped].includes(entry.sha256)) return null
    return { is, entry, lines: more(is.manifest, entry.manifest) }
  }

  /** false: not now, it's being used */
  async function apply(is: Installed, entry: IndexEntry): Promise<boolean> {
    const { id, version } = entry.manifest
    const pack = await catalogue.fetchPack(entry)
    /** it may have been disconnected meanwhile */
    const still = () => installed.get(id)?.sha256 === is.sha256
    if (!still()) return true
    const p = installed.prepare(entry, pack)
    try {
      await tryVersion(p)
    } catch (e) {
      // when nothing starts right now (a busy Mac, no sandbox), that isn't because of this version
      const itsFault = await tryVersion(is).then(
        () => true,
        () => false,
      )
      if (!still()) return true
      installed.discard(id)
      if (itsFault) installed.skip(id, entry.sha256)
      throw new ConnectorInputError(`${is.manifest.name} ${version} doesn’t start, so ${is.manifest.version} stays. ${errMsg(e)}`)
    }
    if (!still()) return true
    if (o.busy(id)) {
      installed.discard(id)
      return false
    }
    installed.use(id)
    log.info(`${id}: ${is.manifest.version} → ${version}`)
    o.replaced(id)
    return true
  }

  async function look() {
    let again = false
    for (const is of installed.all()) {
      const { id } = is.manifest
      const why = catalogue.pulled(id)
      if (why !== kvGet(pulledKey(id))) {
        if (why) kvSet(pulledKey(id), why)
        else kvDelete(pulledKey(id))
        log.warn(`${id}: ${why ? `pulled: ${why}` : 'not pulled any more'}`)
        o.pulled(is, why)
      }
      const to = why ? null : next(id)
      if (!to || to.lines.length) continue
      try {
        again = !(await apply(is, to.entry)) || again
      } catch (e) {
        log.warn(`${id}: not updated: ${errMsg(e)}`)
      }
    }
    if (again) later(() => void inTurn(look), BUSY_WAIT)
  }

  function later(run: () => void, ms: number) {
    const t = setTimeout(() => {
      timers.delete(t)
      run()
    }, ms)
    t.unref()
    timers.add(t)
  }

  function follow() {
    later(follow, LOOK_EVERY)
    void catalogue.refresh(true).then(() => inTurn(look))
  }

  return {
    waiting(id) {
      const lines = next(id)?.lines
      return lines?.length ? lines : null
    },
    take: (id, lines) =>
      inTurn(async () => {
        const to = next(id)
        if (!to) throw new ConnectorInputError('There’s nothing new for it.')
        // the index may have moved on since
        if (JSON.stringify(to.lines) !== JSON.stringify(lines)) throw new ConnectorInputError('There’s a newer one now. Look at what it can do.')
        if (!(await apply(to.is, to.entry))) throw new ConnectorInputError(`${to.is.manifest.name} is being used right now. Try again in a moment.`)
      }),
    look: () => inTurn(look),
    start() {
      off = catalogue.onChange(() => {
        o.changed()
        void inTurn(look)
      })
      follow()
    },
    stop() {
      off?.()
      for (const t of timers) clearTimeout(t)
      timers.clear()
    },
  }
}
