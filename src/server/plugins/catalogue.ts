// Which plugins there are, and at which version: the index that came with igor and the one it fetches.
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { Manifest } from '@shared/plugin'
import { IS_APP, IS_DEV, paths } from '../config'
import { errMsg, fetchWithTimeout, writePrivateJson } from '../connectors/common'
import { logger } from '../log'
import { BUILTINS } from './builtin'
import { entryOf, MAX_PACK_BYTES, officialPacks, openPack, type Pack, packFile, REPO, treeUrl } from './pack'

const log = logger('plugins')

/** index.json on the branch `plugins` of igor's repo, and in the app */
export interface PluginIndex {
  /** commits on main it was made from: of two, the higher one counts for the official plugins */
  n: number
  plugins: IndexEntry[]
  /** id → why, for the owners of those who have it */
  pulled: Record<string, string>
}

/** the one approved version of a plugin */
export interface IndexEntry {
  manifest: Manifest
  /** SVG text */
  icon: string
  /** GitHub name of who made it; null: official */
  by: string | null
  /** https://github.com/…/tree/<commit>/… */
  source: string
  /** of its pack */
  sha256: string
}

export interface Catalogue {
  /** without the built-ins; official first, then by name */
  entries(): IndexEntry[]
  find(id: string): IndexEntry | null
  /** why it was pulled, or null */
  pulled(id: string): string | null
  /** look for a newer index, unless the last look was a moment ago; never throws and keeps the last good one */
  refresh(force?: boolean): Promise<void>
  onChange(fn: () => void): () => void
  /** the one that came with igor, or downloaded; checked */
  fetchPack(e: IndexEntry, signal?: AbortSignal): Promise<Pack>
}

/** a look this recent is recent enough, unless somebody wants to know now */
const FRESH_MS = 10 * 60_000
const MAX_INDEX_BYTES = 20_000_000

/** ~/.igor/cache/plugins.json: the last good one as it came, so that a newer igor sees what this one left out */
interface Kept {
  /** the address it's from */
  base: string
  etag: string | null
  index: unknown
}

/** what igor has of the official plugins itself */
interface Own {
  index: PluginIndex
  pack(e: IndexEntry): Pack | null
}

const Entry = z.object({
  manifest: Manifest,
  icon: z.string().max(10_240),
  by: z
    .string()
    .regex(/^[\w-]{1,39}$/)
    .nullable(),
  source: z.string().startsWith('https://github.com/').max(400),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})
const Index = z.object({ n: z.number(), plugins: z.array(z.unknown()), pulled: z.record(z.string(), z.string()) })

/** Throws when it's no index. A plugin in it that this igor can't read is only left out. */
function parseIndex(raw: unknown): PluginIndex {
  const list = Index.safeParse(raw)
  if (!list.success) throw new Error('That’s no list of plugins.')
  const { n, plugins, pulled } = list.data
  const good = plugins.flatMap((p) => {
    const r = Entry.safeParse(p)
    if (!r.success) log.warn(`left out ${JSON.stringify((p as any)?.manifest?.id)?.slice(0, 40)}: ${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`.slice(0, 500))
    return r.success ? [r.data] : []
  })
  return { n, plugins: good, pulled }
}

const NOTHING: Own = { index: { n: 0, plugins: [], pulled: {} }, pack: () => null }

/** the index and packs that came with the app */
function fromApp(dir: string): Own {
  const file = path.join(dir, 'index.json')
  if (!fs.existsSync(file)) return NOTHING
  return {
    index: parseIndex(JSON.parse(fs.readFileSync(file, 'utf8'))),
    pack(e) {
      const pack = path.join(dir, packFile(e.manifest.id, e.sha256))
      return fs.existsSync(pack) ? openPack(fs.readFileSync(pack, 'utf8'), e.sha256) : null
    },
  }
}

/** A checkout: its folders are the official plugins, whatever is published. */
function fromCheckout(dir: string): Own {
  const packs = officialPacks(dir, (id, why) => log.warn(`${id}: ${why}`))
  return {
    index: { n: Infinity, plugins: packs.map((p) => entryOf(p, null, treeUrl(REPO, 'main', `plugins/${p.manifest.id}`))), pulled: {} },
    pack: (e) => packs.find((p) => p.sha256 === e.sha256) ?? null,
  }
}

async function readUpTo(res: Response, max: number): Promise<string> {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const part of res.body!) {
    size += part.length
    if (size > max) throw new Error('What GitHub sent is too big.')
    parts.push(part)
  }
  return Buffer.concat(parts).toString('utf8')
}

export interface CatalogueOptions {
  /** where index.json and packs/ are published; IGOR_PLUGINS says another one, and then a checkout's own folders don't count */
  base?: string
  /** plugins/ of a checkout, or of the app */
  own?: { checkout: string } | { app: string }
  /** look at a checkout's folders again when something in them is saved */
  watch?: boolean
}

export function createCatalogue(o: CatalogueOptions = {}): Catalogue {
  const elsewhere = o.base ?? process.env.IGOR_PLUGINS
  const base = (elsewhere || `https://raw.githubusercontent.com/${REPO}/plugins`).replace(/\/+$/, '')
  const cache = path.join(paths.cache, 'plugins.json')
  const folder = path.join(paths.repo, 'plugins')
  const from = o.own ?? (IS_APP ? { app: folder } : elsewhere ? null : { checkout: folder })
  const listeners = new Set<() => void>()

  const readOwn = () => (!from ? NOTHING : 'app' in from ? fromApp(from.app) : fromCheckout(from.checkout))
  let own = readOwn()
  let kept: Kept | null = null
  let fetched: PluginIndex | null = null
  try {
    const last = JSON.parse(fs.readFileSync(cache, 'utf8')) as Kept
    if (last.base === base) {
      fetched = parseIndex(last.index)
      kept = last
    }
  } catch {}

  const offered = () => {
    const official = (fetched && fetched.n > own.index.n ? fetched : own.index).plugins.filter((e) => !e.by)
    const others = (fetched?.plugins ?? []).filter((e) => e.by)
    const pulled = (fetched ?? own.index).pulled
    const byName = (a: IndexEntry, b: IndexEntry) => a.manifest.name.localeCompare(b.manifest.name, 'en')
    const entries = new Map<string, IndexEntry>()
    for (const e of [...official.sort(byName), ...others.sort(byName)]) {
      const { id, builtin } = e.manifest
      // what runs inside igor only comes with igor
      if (!builtin && !BUILTINS.some((b) => b.id === id) && !entries.has(id) && !Object.hasOwn(pulled, id)) entries.set(id, e)
    }
    return { entries, pulled }
  }
  let now = offered()
  const changed = () => {
    const before = now
    now = offered()
    if (!isDeepStrictEqual(before, now)) for (const fn of listeners) fn()
  }

  let lastLook = 0
  let looking: Promise<void> | null = null
  let said = ''
  async function look() {
    lastLook = Date.now()
    const res = await fetchWithTimeout(`${base}/index.json`, { timeoutMs: 15_000, what: 'GitHub', headers: kept?.etag ? { 'If-None-Match': kept.etag } : {} })
    if (res.status !== 304) {
      if (!res.ok) throw new Error(`GitHub answered ${res.status}.`)
      const index: unknown = JSON.parse(await readUpTo(res, MAX_INDEX_BYTES))
      fetched = parseIndex(index)
      kept = { base, etag: res.headers.get('etag'), index }
      changed()
      writePrivateJson(cache, kept)
    }
  }

  if (from && 'checkout' in from && (o.watch ?? IS_DEV) && fs.existsSync(from.checkout)) {
    let soon: NodeJS.Timeout
    fs.watch(from.checkout, { recursive: true, persistent: false }, () => {
      clearTimeout(soon)
      soon = setTimeout(() => {
        own = readOwn()
        changed()
      }, 200)
    })
  }

  return {
    entries: () => [...now.entries.values()],
    find: (id) => now.entries.get(id) ?? null,
    pulled: (id) => (Object.hasOwn(now.pulled, id) ? now.pulled[id] : null),
    async refresh(force = false) {
      if (!force && Math.abs(Date.now() - lastLook) < FRESH_MS) return
      looking ??= look()
        .then(() => void (said = ''))
        .catch((e) => {
          // the same again isn't news
          if (errMsg(e) !== said) log.warn(`couldn't look for plugins: ${errMsg(e)}`)
          said = errMsg(e)
        })
        .finally(() => (looking = null))
      await looking
    },
    onChange(fn) {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    async fetchPack(e, signal) {
      let pack = own.pack(e)
      if (!pack) {
        const res = await fetchWithTimeout(`${base}/${packFile(e.manifest.id, e.sha256)}`, { timeoutMs: 60_000, what: 'GitHub', signal })
        if (!res.ok) throw new Error(`Couldn’t download it: GitHub answered ${res.status}.`)
        pack = openPack(await readUpTo(res, 2 * MAX_PACK_BYTES), e.sha256)
      }
      // what the owner was shown, and what an update is compared by, is the index's
      if (!isDeepStrictEqual(pack.manifest, e.manifest)) throw new Error('What was downloaded isn’t what the list said.')
      return pack
    },
  }
}
