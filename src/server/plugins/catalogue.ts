// Which plugins there are, and at which version: the index that came with igor and the one it fetches.
import type { Manifest } from '@shared/plugin'
import type { Pack } from './pack'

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

export function createCatalogue(): Catalogue {
  throw new Error('Not yet.')
}
