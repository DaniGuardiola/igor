// A plugin as it is published and downloaded: its files as one JSON text, the same bytes for the same files.
import type { Manifest } from '@shared/plugin'

export interface Pack {
  bytes: string
  sha256: string
  /** by path in the plugin's folder */
  files: Record<string, string>
  manifest: Manifest
}

/** a folder's files as one JSON text: {"files":{"icon.svg":"…","igor.json":"…"}}, names sorted; throws in plain words */
export function packFolder(_dir: string): Pack {
  throw new Error('Not yet.')
}

/** checked: the hash, then the names; throws in plain words */
export function openPack(_bytes: string, _sha256: string): Pack {
  throw new Error('Not yet.')
}

/** files 0600, folders 0700 */
export function writePack(_p: Pack, _dir: string): void {
  throw new Error('Not yet.')
}
