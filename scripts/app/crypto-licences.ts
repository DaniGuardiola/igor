// Writes crypto-licences.txt: the licences of the Rust libraries compiled into Matrix's encryption (a .wasm file of
// @matrix-org/matrix-sdk-crypto-wasm), whose package only has its own. Run it by hand when its version changes; the
// build only checks that the file is for the version it ships. Needs cargo (brew install rust).
//
//   bun scripts/app/crypto-licences.ts
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ROOT } from './deps'
import { allowed } from './licences'

export const CRYPTO_LICENCES = path.join(import.meta.dirname, 'crypto-licences.txt')
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules/@matrix-org/matrix-sdk-crypto-wasm/package.json'), 'utf8'))
/** first line of the file: what it was made for */
export const cryptoLicencesHeader = () => `The Rust libraries in matrix-sdk-crypto-wasm ${version}.`

interface Crate {
  id: string
  name: string
  version: string
  license: string | null
  repository: string | null
  authors: string[]
  manifest_path: string
  targets: { kind: string[] }[]
}
interface Metadata {
  packages: Crate[]
  resolve: { root: string; nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }[] }
}

/** The crates that are in the result: not what only builds or tests it. */
export function compiledIn(m: Metadata): Crate[] {
  const crates = new Map(m.packages.map((p) => [p.id, p]))
  const nodes = new Map(m.resolve.nodes.map((n) => [n.id, n]))
  const seen = new Set<string>()
  const visit = (id: string) => {
    if (seen.has(id) || crates.get(id)!.targets.some((t) => t.kind.includes('proc-macro'))) return
    seen.add(id)
    for (const d of nodes.get(id)?.deps ?? []) if (d.dep_kinds.some((k) => k.kind === null)) visit(d.pkg)
  }
  visit(m.resolve.root)
  return [...seen].filter((id) => id !== m.resolve.root).map((id) => crates.get(id)!)
}

function textOf(crate: Crate): string {
  const dir = path.dirname(crate.manifest_path)
  let files = fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice|copyright|unlicense)([.-].*)?$/i.test(f) && fs.statSync(path.join(dir, f)).isFile())
  // nearly all are under either of two, and this one is short
  const mit = files.filter((f) => /mit/i.test(f))
  if (mit.length && /\bMIT\b/.test(crate.license ?? '') && /\sOR\s|\//.test(crate.license ?? '')) files = mit
  if (files.length) return files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').replaceAll('\r\n', '\n').trim()).join('\n\n')
  return [`Licensed under ${crate.license}.`, crate.authors.length && `By ${crate.authors.map((a) => a.replace(/\s*<[^>]*>/, '')).join(', ')}.`, crate.repository].filter(Boolean).join('\n')
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-crypto-licences-'))
  try {
    const url = `https://github.com/matrix-org/matrix-rust-sdk-crypto-wasm/archive/refs/tags/v${version}.tar.gz`
    const res = await fetch(url)
    if (!res.ok) throw new Error(`${url}: ${res.status}`)
    fs.writeFileSync(path.join(tmp, 'a.tar.gz'), Buffer.from(await res.arrayBuffer()))
    execFileSync('/usr/bin/tar', ['-xzf', 'a.tar.gz', '--strip-components=1'], { cwd: tmp })
    // downloads the sources, and builds nothing
    const out = execFileSync('cargo', ['metadata', '--locked', '--format-version=1', '--filter-platform=wasm32-unknown-unknown'], {
      cwd: tmp,
      env: { ...process.env, CARGO_HOME: path.join(tmp, 'cargo') },
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    })
    const crates = compiledIn(JSON.parse(out))
    const refused = crates.filter((c) => !allowed((c.license ?? '').replaceAll('/', ' OR ')))
    if (refused.length) throw new Error(`igor.app can't include: ${refused.map((c) => `${c.name} (${c.license})`).join(', ')}`)
    const texts = new Map<string, string[]>()
    const add = (name: string, text: string) => texts.set(text, [...(texts.get(text) ?? []), name])
    for (const c of crates) add(`${c.name} ${c.version} (${c.license})`, textOf(c))
    const std = await fetch('https://raw.githubusercontent.com/rust-lang/rust/1.90.0/LICENSE-MIT')
    if (!std.ok) throw new Error(`Rust's licence: ${std.status}`)
    add("Rust's standard library (MIT OR Apache-2.0)", (await std.text()).trim())
    const blocks = [...texts].map(([text, of]) => `${of.sort().join('\n')}\n\n${text}`).sort()
    fs.writeFileSync(CRYPTO_LICENCES, `${[cryptoLicencesHeader(), ...blocks].join(`\n\n${'-'.repeat(80)}\n\n`)}\n`)
    console.log(`${CRYPTO_LICENCES}: ${crates.length} crates, ${blocks.length} licences`)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

if (import.meta.main) await main()
