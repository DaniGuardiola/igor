// Banks ran inside igor once, with the sign-in in connectors/bank/. As a plugin its code only reaches connectors/bank/data/.
import fs from 'node:fs'
import path from 'node:path'
import { connectorDir, errMsg, readLinked } from '../connectors/common'
import { logger } from '../log'
import type { Catalogue } from './catalogue'
import { installed } from './installed'

const log = logger('plugins')

/**
 * Whoever was connected still is: they have the plugin now. The file moves last, and only where none is, so whatever goes
 * wrong, or stops igor halfway, leaves it where it is for the next start. True: there's a plugin to use.
 */
export async function moveBank(catalogue: Catalogue): Promise<boolean> {
  const dir = connectorDir('bank')
  const [from, to] = [path.join(dir, 'banking.json'), path.join(dir, 'data', 'banking.json')]
  if (!fs.existsSync(from) || fs.existsSync(to)) return false
  try {
    const had = readLinked('bank') !== null
    if (had && !installed.get('bank')) {
      const entry = catalogue.find('bank')
      if (!entry) throw new Error('there is no plugin for it')
      installed.prepare(entry, await catalogue.fetchPack(entry, AbortSignal.timeout(10_000)))
      installed.use('bank')
    }
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 })
    fs.renameSync(from, to)
    fs.chmodSync(to, 0o600)
    log.info('bank: its sign-in is the plugin’s now')
    return had
  } catch (e) {
    log.warn(`bank: its sign-in stays where it was for now: ${errMsg(e)}`)
    return false
  }
}
