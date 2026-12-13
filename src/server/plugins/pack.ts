// A plugin as it is published and downloaded: its files as one JSON text, the same bytes for the same files. Nothing is
// built, so what a person read is what runs. igor, scripts/plugins.ts and CI all make and open packs with this.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Manifest } from '@shared/plugin'
import { repository } from '../../../package.json'
import type { IndexEntry } from './catalogue'

export interface Pack {
  bytes: string
  sha256: string
  /** by path in the plugin's folder */
  files: Record<string, string>
  manifest: Manifest
}

/** igor's own repository on GitHub: "owner/name" */
export const REPO = repository.slice('github:'.length)

const MAX_FILES = 60
export const MAX_PACK_BYTES = 400_000
/** also what a folder in somebody's repository may be called */
export const PACK_NAME = /^(?!.*\.\.)[A-Za-z0-9_][\w.-]*(\/[A-Za-z0-9_][\w.-]*){0,4}$/
const BELONGS = /^(igor\.json|icon\.svg|README\.md|LICENSE|skills\/.+\.md|(?!skills\/).+\.ts)$/
const TEST = /\.test\.ts$/
/** what isn't text, can't be seen, or makes a text read differently from what it is; emoji and some scripts need a joiner */
const NOT_PLAIN = /[^\P{Cc}\n\t]|[^\P{Cf}\u200c\u200d]|[\u2028\u2029\u115f\u1160\u3164\uffa0\ufe00-\ufe0e\u{e0100}-\u{e01ef}]/u

/** a folder's files as one JSON text: {"files":{"icon.svg":"…","igor.json":"…"}}, names sorted; throws in plain words */
export function packFolder(dir: string): Pack {
  const found: Record<string, string> = {}
  const walk = (folder: string) => {
    const entries = fs.readdirSync(path.join(dir, folder), { withFileTypes: true })
    if (!entries.length) throw new Error(`${folder || 'It'} is empty.`)
    for (const e of entries) {
      const name = folder ? `${folder}/${e.name}` : e.name
      if (e.name === '.git' || e.name === '.DS_Store' || (e.isFile() && TEST.test(name))) continue
      if (e.isDirectory()) walk(name)
      else {
        const file = path.join(dir, name)
        if (!e.isFile()) throw new Error(`${name} is a link.`)
        if (!belongs(name)) throw new Error(`${name} can't be part of a plugin.`)
        if (fs.statSync(file).size > MAX_PACK_BYTES) throw new Error(`${name} is too big.`)
        found[name] = text(name, fs.readFileSync(file))
      }
    }
  }
  walk('')
  const files = Object.fromEntries(Object.entries(found).sort(([a], [b]) => (a < b ? -1 : 1)))
  const bytes = JSON.stringify({ files })
  return { bytes, sha256: sha256(bytes), files, manifest: check(files, bytes) }
}

/** checked: the hash, then the names; throws in plain words */
export function openPack(bytes: string, expected: string): Pack {
  if (sha256(bytes) !== expected) throw new Error('What was downloaded isn’t what was approved.')
  const files = JSON.parse(bytes).files as Record<string, string>
  if (!files || typeof files !== 'object' || !Object.values(files).every((f) => typeof f === 'string')) throw new Error('What was downloaded isn’t a plugin.')
  return { bytes, sha256: expected, files, manifest: check(files, bytes) }
}

/** files 0600, folders 0700 */
export function writePack(p: Pack, dir: string): void {
  for (const [name, content] of Object.entries(p.files)) {
    const file = path.join(dir, name)
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, content, { mode: 0o600, flag: 'wx' })
  }
}

/** igor.json, or what's wrong with it in one line */
export function parseManifest(json: string): Manifest {
  const r = Manifest.safeParse(JSON.parse(json))
  if (r.success) return r.data
  throw new Error(`igor.json: ${r.error.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; ')}`)
}

/** where a pack is, beside index.json. It never changes once it's there. */
export const packFile = (id: string, sha: string) => `packs/${id}-${sha.slice(0, 12)}.json`

/** the packs of plugins/ in a checkout of igor, without the ones that run inside it: those only come with igor itself */
export function officialPacks(plugins: string, wrong: (id: string, why: string) => void): Pack[] {
  const out: Pack[] = []
  for (const id of fs.existsSync(plugins) ? fs.readdirSync(plugins).sort() : []) {
    const dir = path.join(plugins, id)
    if (!fs.existsSync(path.join(dir, 'igor.json'))) continue
    try {
      const { builtin, id: named } = parseManifest(fs.readFileSync(path.join(dir, 'igor.json'), 'utf8'))
      if (named !== id) throw new Error(`igor.json says "${named}", and its folder "${id}".`)
      if (!builtin) out.push(packFolder(dir))
    } catch (e) {
      wrong(id, (e as Error).message)
    }
  }
  return out
}

export const entryOf = (p: Pack, by: string | null, source: string): IndexEntry => ({ manifest: p.manifest, icon: p.files['icon.svg'], by, source, sha256: p.sha256 })

/** a folder at a commit, as a page on GitHub */
export const treeUrl = (repo: string, commit: string, folder: string) => `https://github.com/${repo}/tree/${commit}${folder && `/${folder}`}`

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const belongs = (name: string) => PACK_NAME.test(name) && BELONGS.test(name) && !TEST.test(name)

function text(name: string, bytes: Buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new Error(`${name} isn't text.`)
  }
}

/** the same for a folder and for what was downloaded */
function check(files: Record<string, string>, bytes: string): Manifest {
  const names = Object.keys(files)
  for (const name of names) {
    if (!belongs(name)) throw new Error(`${name} can't be part of a plugin.`)
    if (files[name].includes('\r')) throw new Error(`${name} has Windows line endings.`)
    if (NOT_PLAIN.test(files[name])) throw new Error(`${name} has characters that can't be seen.`)
  }
  // a Mac's disk takes them for the same file
  if (new Set(names.map((n) => n.toLowerCase())).size < names.length) throw new Error('Two of its files have the same name.')
  if (names.length > MAX_FILES) throw new Error(`It has more than ${MAX_FILES} files.`)
  if (Buffer.byteLength(bytes) > MAX_PACK_BYTES) throw new Error(`It's bigger than ${MAX_PACK_BYTES / 1000} KB.`)
  for (const name of ['igor.json', 'icon.svg']) if (!Object.hasOwn(files, name)) throw new Error(`It has no ${name}.`)

  const m = parseManifest(files['igor.json'])
  const has = (ending: string) => names.some((n) => n.endsWith(ending))
  if (m.builtin) throw new Error('What runs inside igor only comes with igor.')
  if (m.hosts && !Object.hasOwn(files, 'index.ts')) throw new Error('igor.json has "hosts", but there is no index.ts.')
  if (!m.hosts && has('.ts')) throw new Error('It has code, but igor.json has no "hosts" it talks to.')
  if (!m.server && !m.hosts && !has('/SKILL.md')) throw new Error('It has no "server" or "hosts" in igor.json, and no skills.')
  return m
}
