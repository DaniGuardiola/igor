// The plugins from the index on this Mac: ~/.igor/plugins/<id>/ has the files of its pack and installed.json.
import fs from 'node:fs'
import path from 'node:path'
import { type Manifest, PLUGIN_ID } from '@shared/plugin'
import { paths } from '../config'
import { writePrivateJson } from '../connectors/common'
import type { IndexEntry } from './catalogue'
import { type Pack, parseManifest, writePack } from './pack'

export interface Installed {
  manifest: Manifest
  /** its files */
  dir: string
  sha256: string
  by: string | null
  source: string
  /** sha256 of an update that didn't start: not tried again */
  skipped?: string
}

type Note = Omit<Installed, 'manifest' | 'dir'>

/** .new-<id> is getting ready; .old-<id> is there for the moment in which the new one takes its place */
const folder = (id: string, which: '' | '.new-' | '.old-' = '') => path.join(paths.plugins, `${which}${id}`)
const gone = (dir: string) => fs.rmSync(dir, { recursive: true, force: true })

function read(dir: string): Installed | null {
  try {
    const note = JSON.parse(fs.readFileSync(path.join(dir, 'installed.json'), 'utf8')) as Note
    return { ...note, manifest: parseManifest(fs.readFileSync(path.join(dir, 'igor.json'), 'utf8')), dir }
  } catch {
    return null
  }
}

/** igor was stopped between the two renames of `use` */
function putBack(id: string) {
  if (fs.existsSync(folder(id, '.old-')) && !fs.existsSync(folder(id))) fs.renameSync(folder(id, '.old-'), folder(id))
}

export const installed = {
  all(): Installed[] {
    const names = fs.existsSync(paths.plugins) ? fs.readdirSync(paths.plugins) : []
    const ids = new Set(names.map((n) => n.replace(/^\.old-/, '')))
    return [...ids].sort().flatMap((id) => this.get(id) ?? [])
  },

  get(id: string): Installed | null {
    if (!PLUGIN_ID.test(id)) return null
    putBack(id)
    return read(folder(id))
  },

  /** put a pack beside the one in use, not in its place */
  prepare(e: IndexEntry, p: Pack): Installed {
    const dir = folder(p.manifest.id, '.new-')
    gone(dir)
    writePack(p, dir)
    // last: without it the folder counts for nothing
    writePrivateJson(path.join(dir, 'installed.json'), { sha256: p.sha256, by: e.by, source: e.source } satisfies Note)
    return read(dir)!
  },

  /** the prepared one takes over */
  use(id: string): void {
    if (!read(folder(id, '.new-'))) throw new Error(`There's no ${id} to use.`)
    putBack(id)
    gone(folder(id, '.old-'))
    if (fs.existsSync(folder(id))) fs.renameSync(folder(id), folder(id, '.old-'))
    fs.renameSync(folder(id, '.new-'), folder(id))
    gone(folder(id, '.old-'))
  },

  /** forget the prepared one */
  discard(id: string): void {
    gone(folder(id, '.new-'))
  },

  remove(id: string): void {
    // in this order: an old one left behind would come back
    for (const which of ['.new-', '.old-', ''] as const) gone(folder(id, which))
  },

  skip(id: string, sha256: string): void {
    const is = this.get(id)
    if (is) writePrivateJson(path.join(is.dir, 'installed.json'), { sha256: is.sha256, by: is.by, source: is.source, skipped: sha256 } satisfies Note)
  },
}
