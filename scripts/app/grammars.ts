// The licences of the language grammars and colour themes in the web app. Shiki's packages say MIT, but what is in
// them was collected from several hundred projects, each with its own licence. tm-grammars and tm-themes, which
// Shiki is made from, say which. (Their versions in package.json have to be the ones Shiki was made from.)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { allowed, type Licence } from './licences'

interface Source {
  name: string
  license?: string
  source: string
}

/** Licences that tm-grammars couldn't name, read by a person. */
const READ: Record<string, string> = { elixir: 'Apache-2.0' }

/** TextMate's own ones have their licence in the README, all the same. */
const TEXTMATE: Pick<Licence, 'license' | 'text'> = {
  license: "TextMate bundle's licence",
  text: 'Permission to copy, use, modify, sell and distribute this software is granted. This software is provided "as is" without express or implied warranty, and with no claim as to its suitability for any purpose.',
}

/** file name in the package → the licence text its NOTICE has for it */
export function readNotice(notice: string): Map<string, string> {
  const texts = new Map<string, string>()
  for (const block of notice.split(/^={50,}$/m)) {
    const files = /^Files:\s+(.+)$/m.exec(block)?.[1]
    const text = block.split(/^-{50,}$/m)[1]?.trim()
    if (files && text) for (const f of files.split(',')) texts.set(f.trim().replace(/\.json$/, ''), text)
  }
  return texts
}

/** One licence per grammar or theme; those that igor can't include, or nobody knows, throw. */
export function grammarLicences(names: string[], sources: Source[], notice: Map<string, string>): Licence[] {
  const found: Licence[] = []
  const refused: string[] = []
  for (const name of names) {
    const from = sources.find((s) => s.name === name)
    const repo = /^https:\/\/github\.com\/([^/]+\/[^/]+)\//.exec(from?.source ?? '')?.[1]
    const license = READ[name] ?? from?.license
    const text = notice.get(name)
    const title = `${name}, from https://github.com/${repo}`
    if (repo?.startsWith('textmate/') && !license) found.push({ name: title, ...TEXTMATE })
    else if (repo && license && text && license !== 'NOASSERTION' && !/^GNU/i.test(license) && allowed(license)) found.push({ name: title, license, text })
    else refused.push(`${name} (${license ?? 'licence unknown'})`)
  }
  if (refused.length) throw new Error(`igor can't include these languages or themes, see src/web/lib/shiki.ts: ${refused.join(', ')}`)
  return found
}

/** Of every grammar and theme among the files that ended up in the web app. */
export async function licencesOfGrammars(files: Iterable<string>): Promise<Licence[]> {
  const names = (part: string) => [...files].flatMap((f) => new RegExp(`/@shikijs/${part}/dist/([\\w-]+)\\.mjs$`).exec(f)?.[1] ?? [])
  const of = async (part: 'langs' | 'themes', name: 'tm-grammars' | 'tm-themes') => {
    const dir = path.dirname(fileURLToPath(import.meta.resolve(name)))
    const shiki = JSON.parse(fs.readFileSync(path.join(dir, '../@shikijs', part, 'package.json'), 'utf8')).devDependencies[name]
    const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    if (shiki.replace(/^\^/, '') !== version) throw new Error(`Shiki's ${part} are made from ${name} ${shiki}: install that one (package.json has ${version})`)
    const all = await import(name)
    const found = names(part)
    if (!found.length) throw new Error(`no Shiki ${part} in the web app? Check how scripts/app/grammars.ts finds them`)
    return grammarLicences(found, [...(all.grammars ?? []), ...(all.injections ?? []), ...(all.themes ?? [])], readNotice(fs.readFileSync(path.join(dir, 'NOTICE'), 'utf8')))
  }
  return [...(await of('langs', 'tm-grammars')), ...(await of('themes', 'tm-themes'))]
}
