// `igor uninstall`: says exactly what goes, asks, and takes only that. Everything igor made on this Mac is
// either in this list or in igor's home.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { HOME, IS_APP, paths } from '../server/config'
import { commandLinks } from '../service/command'
import { appBundle, bundleId } from '../service/install'
import * as launchd from '../service/launchd'
import { remove } from '../service/service'
import { askYesNo, canAsk, CliError, note, print } from './terminal'

const short = (p: string) => (p.startsWith(`${HOME}/`) ? `~${p.slice(HOME.length)}` : p)

/** what macOS keeps for the app: caches, the window's place, the web view's storage */
function appFiles(id: string): string[] {
  return [`Caches/${id}`, `HTTPStorages/${id}`, `HTTPStorages/${id}.binarycookies`, `Preferences/${id}.plist`, `Saved Application State/${id}.savedState`, `WebKit/${id}`]
    .map((p) => path.join(HOME, 'Library', p))
    .filter((p) => fs.existsSync(p))
}

/** Homebrew keeps a list of what it installed: it has to take the app away itself. */
const fromHomebrew = () => ['/opt/homebrew', '/usr/local'].some((prefix) => fs.existsSync(path.join(prefix, 'Caskroom/igor')))

function toTrash(file: string) {
  const trash = path.join(HOME, '.Trash')
  const name = path.basename(file).replace(/^\./, '')
  let to = path.join(trash, name)
  if (fs.existsSync(to)) to = path.join(trash, `${name} ${new Date().toISOString().replace(/[:.]/g, '-')}`)
  fs.mkdirSync(trash, { recursive: true })
  fs.renameSync(file, to)
}

/** The window may be open: it would only say that igor is gone. */
function quitApp(bundle: string) {
  const program = path.join(bundle, 'Contents/MacOS/igor')
  const ps = execFileSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  for (const line of ps.split('\n')) {
    const [, pid, command] = /^\s*(\d+) (.*)$/.exec(line) ?? []
    if (command === program || command?.startsWith(`${program} `)) process.kill(Number(pid), 'SIGTERM')
  }
}

export async function uninstall(o: { data: boolean; yes: boolean }): Promise<void> {
  const bundle = IS_APP ? appBundle() : null
  const brew = bundle !== null && fromHomebrew()
  const links = IS_APP && !brew ? commandLinks().filter((l) => fs.readlinkSync(l).startsWith(`${bundle}/`) || !fs.existsSync(l)) : []
  const id = bundle && bundleId(bundle)
  const rest = id ? appFiles(id) : []
  const plists = process.platform === 'darwin' ? launchd.files() : []

  print('This takes igor off this Mac:')
  print('  - igor and its assistants stop, and their computer is turned off')
  for (const f of plists) print(`  - ${short(f)}, which starts igor`)
  for (const f of links) print(`  - ${short(f)}, this command`)
  if (bundle && !brew) print(`  - ${short(bundle)}, to the Trash`)
  for (const f of rest) print(`  - ${short(f)}`)
  if (o.data) print(`  - ${short(paths.home)}, to the Trash: your assistants, all conversations, memory, files, settings, and their computer with its sign-ins`)
  print()
  if (!o.data) print(`Your assistants, conversations, files and settings stay in ${short(paths.home)}. With --data they go, too.`)
  if (!bundle) print(`The folder igor runs from stays: ${short(paths.repo)}`)
  if (brew) print('Homebrew installed the app. Afterwards, let it take it away: brew uninstall --cask igor')

  if (!o.yes) {
    if (!canAsk()) throw new CliError('Nothing was removed. Add --yes to do it without a question.', 2)
    if (!(await askYesNo('\nGo ahead?'))) return note('Nothing was removed.')
  }
  await remove()
  if (bundle) quitApp(bundle)
  for (const f of [...links, ...rest]) fs.rmSync(f, { recursive: true, force: true })
  if (o.data && fs.existsSync(paths.home)) toTrash(paths.home)
  // last: this very program is in it
  if (bundle && !brew) toTrash(bundle)
  print('igor is gone from this Mac.')
}
