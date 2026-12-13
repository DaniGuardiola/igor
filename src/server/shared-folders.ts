// igor's folders that the computer has, too, and writes in (`binds` in computer/docker.ts). A file there can be a link made in the
// computer, and one that leads out would have igor read or write for it what it isn't given (secrets/). So igor asks here first.
import fs from 'node:fs'
import path from 'node:path'
import { paths } from './config'
import { logger } from './log'

const log = logger('files')

/** `file` with all links followed, when it is still in one of the `folders` then; else null. */
export function realPathIn(folders: string[], file: string): string | null {
  const real = followed(file)
  return real && folders.some((folder) => `${real}/`.startsWith(`${followed(folder)}/`)) ? real : null
}

/** what the log has already, since igor started */
const told = new Set<string>()

/** The real path of something in one of the shared folders; null: it leads out of them, so igor leaves it alone. */
export function sharedPath(file: string): string | null {
  const real = realPathIn([paths.agents, paths.shared, paths.files], file)
  if (!real && !told.has(file)) {
    told.add(file)
    log.warn(`${path.relative(paths.home, file)} leads out of agents/, shared/ and files/ through a link, so igor leaves it alone`)
  }
  return real
}

/** where `file` really is, or would be made; null for a link to nothing */
function followed(file: string): string | null {
  let there = file
  while (!exists(there)) there = path.dirname(there)
  try {
    return path.join(fs.realpathSync(there), path.relative(there, file))
  } catch {
    return null
  }
}

function exists(file: string) {
  try {
    return !!fs.lstatSync(file, { throwIfNoEntry: false })
  } catch {
    return false
  }
}
