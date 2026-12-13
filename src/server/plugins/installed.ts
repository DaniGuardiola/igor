// The plugins from the index on this Mac: ~/.igor/plugins/<id>/ has the files of its pack and installed.json.
import type { Manifest } from '@shared/plugin'
import type { IndexEntry } from './catalogue'
import type { Pack } from './pack'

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

const notYet = (): never => {
  throw new Error('Not yet.')
}

export const installed: {
  all(): Installed[]
  get(id: string): Installed | null
  /** put a pack beside the one in use, not in its place */
  prepare(e: IndexEntry, p: Pack): Installed
  /** the prepared one takes over */
  use(id: string): void
  /** forget the prepared one */
  discard(id: string): void
  remove(id: string): void
  skip(id: string, sha256: string): void
} = { all: notYet, get: notYet, prepare: notYet, use: notYet, discard: notYet, remove: notYet, skip: notYet }
