// Writes bun-licences.txt: Bun's licence, and those of the libraries compiled into it, which its releases only
// link to. Run it by hand when its version changes (deps.ts); the build only checks that the file is for that one.
//
//   bun scripts/app/bun-licences.ts
import fs from 'node:fs'
import path from 'node:path'
import { deps } from './deps'

export const BUN_LICENCES = path.join(import.meta.dirname, 'bun-licences.txt')
const TAG = `bun-v${deps.bun.version}`
/** first line of the file: what it was made for */
export const bunLicencesHeader = () => `For Bun ${deps.bun.version}.`

const LICENCE_FILE = /^(licen[cs]e|copying|notice|copyright)([.-].*)?$/i
/** on Windows only, or only used to build Bun */
const NOT_IN_IT = ['index.ts', 'libuv.ts', 'nodejs-headers.ts', 'sqlite.ts', 'webkit.ts']

async function get(url: string): Promise<string> {
  const res = await fetch(url, { headers: { accept: 'application/vnd.github.raw+json', 'user-agent': 'igor' } })
  if (!res.ok) throw new Error(`${url}: ${res.status}`)
  return res.text()
}
// raw.githubusercontent.com doesn't have every commit; the API does, but answers only 60 times an hour
const raw = (repo: string, ref: string, file: string) =>
  get(`https://raw.githubusercontent.com/${repo}/${ref}/${file}`).catch(() => get(`https://api.github.com/repos/${repo}/contents/${file}?ref=${ref}`))
const list = async (repo: string, ref: string, dir = ''): Promise<{ name: string; type: string }[]> => JSON.parse(await get(`https://api.github.com/repos/${repo}/contents/${dir}?ref=${ref}`))

async function main() {
  const blocks: string[] = []
  const add = (name: string, text: string) => blocks.push(`${name}\n\n${text.replaceAll('\r\n', '\n').trim()}`)
  add(`Bun ${deps.bun.version}, https://github.com/oven-sh/bun/tree/${TAG}`, await raw('oven-sh/bun', TAG, 'LICENSE.md'))

  // JavaScriptCore is under the LGPL: igor.app has Bun as its project released it, and these are its sources
  const webkit = /WEBKIT_VERSION = "(\w+)"/.exec(await raw('oven-sh/bun', TAG, 'scripts/build/deps/webkit.ts'))![1]
  const sources = `https://github.com/oven-sh/WebKit/tree/${webkit}`
  add(`JavaScriptCore and parts of WebCore, in Bun, ${sources}`, await raw('oven-sh/WebKit', webkit, 'Source/JavaScriptCore/COPYING.LIB'))
  add('WebCore (some files)', await raw('oven-sh/WebKit', webkit, 'Source/WebCore/LICENSE-LGPL-2.1'))
  add('WebKit (other files)', await raw('oven-sh/WebKit', webkit, 'Source/WebCore/LICENSE-APPLE'))

  for (const { name: file } of await list('oven-sh/bun', TAG, 'scripts/build/deps')) {
    if (!file.endsWith('.ts') || NOT_IN_IT.includes(file)) continue
    const text = await raw('oven-sh/bun', TAG, `scripts/build/deps/${file}`)
    const repo = /repo: "([^"]+)"/.exec(text)?.[1]
    const commit = /_COMMIT\s*=\s*"(\w+)"/.exec(text)?.[1]
    if (!repo || !commit) throw new Error(`can't read what ${file} is`)
    let files = (await list(repo, commit)).filter((f) => f.type === 'file' && LICENCE_FILE.test(f.name))
    // zstd is under either of two: its COPYING is the GPL, which nobody has to choose
    if (repo === 'facebook/zstd') files = files.filter((f) => f.name === 'LICENSE')
    // ones without a file of their own have it at the top of their source
    const own = files.length ? await Promise.all(files.map((f) => raw(repo, commit, f.name))) : [/^\/\*[^]*?\*\//.exec(await raw(repo, commit, `${repo.split('/')[1]}.c`))![0]]
    add(`${repo.split('/')[1]}, in Bun, https://github.com/${repo}/tree/${commit}`, own.join('\n\n'))
  }
  for (const part of ['bun-usockets', 'bun-uws']) add(`${part}, in Bun`, await raw('oven-sh/bun', TAG, `packages/${part}/LICENSE`))
  fs.writeFileSync(BUN_LICENCES, `${[bunLicencesHeader(), ...blocks].join(`\n\n${'-'.repeat(80)}\n\n`)}\n`)
  console.log(`${BUN_LICENCES}: ${blocks.length} licences`)
}

if (import.meta.main) await main()
