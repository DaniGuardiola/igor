// Banks ran inside igor once, with the sign-in in connectors/bank/. As a plugin its code only reaches connectors/bank/data/.
import fs from 'node:fs'
import path from 'node:path'
import { connectorDir, errMsg, readLinked, writeLinked } from '../connectors/common'
import { logger } from '../log'
import type { Catalogue } from './catalogue'
import { installed } from './installed'

const log = logger('plugins')

/**
 * Its sign-in moves, never over a newer one, and whoever was connected gets the plugin. When that can't be had yet, the sign-in
 * waits for it, or for Connect. True: there's a plugin to use.
 */
export async function moveBank(catalogue: Catalogue): Promise<boolean> {
  const dir = connectorDir('bank')
  const [from, to] = [path.join(dir, 'banking.json'), path.join(dir, 'data', 'banking.json')]
  const linked = readLinked('bank')
  try {
    if (fs.existsSync(from) && !fs.existsSync(to)) {
      fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 })
      fs.chmodSync(from, 0o600)
      fs.renameSync(from, to)
      const { banks } = JSON.parse(fs.readFileSync(to, 'utf8')) as { banks: { expiresAt: string; aspsp: { name: string } }[] }
      if (linked) writeLinked('bank', { account: linked.account, ends: banks.map((b) => ({ on: b.expiresAt, what: b.aspsp.name })) })
      log.info('bank: its sign-in is the plugin’s now')
    }
    if (!linked || installed.get('bank')) return false
    const entry = catalogue.find('bank')
    // nobody else's plugin gets a sign-in the owner gave to igor
    if (!entry || entry.by) throw new Error('there is no plugin for it')
    installed.prepare(entry, await catalogue.fetchPack(entry, AbortSignal.timeout(10_000)))
    installed.use('bank')
    return true
  } catch (e) {
    log.warn(`bank: not connected for now: ${errMsg(e)}`)
    return false
  }
}
