// THIRD-PARTY-NOTICES for igor.app: the licence of everything that isn't igor's own in the folder
// build-server.ts makes. The npm packages are exactly the ones whose code ended up in a bundle.
import fs from 'node:fs'
import path from 'node:path'

/** the npm package a bundled file belongs to (its folder), or null for igor's own code */
export function packageDir(file: string): string | null {
  const at = file.lastIndexOf('node_modules/')
  if (at < 0 || file.startsWith('\0')) return null
  const rest = file.slice(at + 'node_modules/'.length).split('/')
  const name = rest[0].startsWith('@') ? rest.slice(0, 2) : rest.slice(0, 1)
  if (rest.length <= name.length) return null
  return file.slice(0, at) + ['node_modules', ...name].join('/')
}

export interface Licence {
  name: string
  /** the SPDX expression */
  license: string
  text: string
}

/** May igor.app include something under this licence? Anything GNU is out, unless another one can be chosen instead. */
export function allowed(spdx: string): boolean {
  const gnu = /\b[AL]?GPL/i
  return spdx
    .replace(/[()]/g, '')
    .split(/\sOR\s/i)
    .some((choice) => !gnu.test(choice) && choice.trim() !== '' && !/unlicensed|see license/i.test(choice))
}

/**
 * Not open source, but meant to be part of apps ("for apps that bundle the SDK" in its README), under
 * Anthropic's terms, which its licence file points to. Only the SDK's JavaScript: never Claude Code itself.
 */
const ON_THEIR_TERMS = /^@anthropic-ai\/claude-agent-sdk \d/

export function packageLicence(dir: string): Licence {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const license = typeof pkg.license === 'string' ? pkg.license : (pkg.license?.type ?? pkg.licenses?.map((l: { type: string }) => l.type).join(' OR ') ?? '')
  const name = `${pkg.name} ${pkg.version}`
  const files = fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice|ofl)([.-].*)?$/i.test(f) && fs.statSync(path.join(dir, f)).isFile())
  const who = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name
  const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
  // some packages only name their licence
  const text = files.length
    ? files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').replaceAll('\r\n', '\n').trim()).join('\n\n')
    : [`Licensed under ${license}.`, who && `By ${who}.`, repo].filter(Boolean).join('\n')
  return { name, license, text }
}

const RULE = `\n\n${'-'.repeat(80)}\n\n`

/** One text for the whole app; packages with the same licence text share it. */
export function notices(packages: Licence[], programs: Licence[], libraries: string[]): string {
  const refused = packages.filter((p) => !allowed(p.license) && !ON_THEIR_TERMS.test(p.name))
  if (refused.length) throw new Error(`igor.app can't include: ${refused.map((p) => `${p.name} (${p.license || 'no licence'})`).join(', ')}`)
  const byText = new Map<string, Licence[]>()
  for (const p of packages) byText.set(p.text, [...(byText.get(p.text) ?? []), p])
  return (
    [
      `igor is released under the MIT licence (see LICENSE). igor.app also contains other people's work, under the licences below: first the programs it brings along, then the JavaScript packages compiled into igor and what its web app uses to colour code, then the Go libraries compiled into those programs, then the Rust libraries in Matrix's encryption.`,
      ...programs.map((p) => `${p.name} (${p.license})\n\n${p.text}`),
      ...[...byText.values()].map((ps) => `${ps.map((p) => `${p.name} (${p.license})`).join('\n')}\n\n${ps[0].text}`),
      ...libraries.map((l) => l.trim()),
    ].join(RULE) + '\n'
  )
}
