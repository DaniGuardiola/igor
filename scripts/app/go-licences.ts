// Writes go-licences.txt: the licences of the Go libraries compiled into limactl, colima and docker, whose
// binaries don't carry them. Run it by hand when their versions change (deps.ts); the build only checks
// that the file is for the versions it ships.
//
//   bun scripts/app/go-licences.ts
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dep, deps } from './deps'

export const GO_LICENCES = path.join(import.meta.dirname, 'go-licences.txt')
/** first line of the file: what it was made for */
export const goLicencesHeader = () => `For limactl ${deps.lima.version}, colima ${deps.colima.version} and docker ${deps.docker.version}.`

const LICENCE_FILE = /^(licen[cs]e|copying|notice|copyright|patents)([.-].*)?$/i

async function unpack(url: string, dir: string) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: ${res.status}`)
  const file = path.join(dir, 'archive')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()))
  // macOS's tar reads zip files too
  execFileSync('/usr/bin/tar', ['-xf', file, '-C', dir])
  fs.rmSync(file)
}

/** [name shown, text] of every licence file under `dir` */
function* licences(dir: string, rel = ''): Generator<[string, string]> {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const p = path.join(rel, e.name)
    if (e.isDirectory()) yield* licences(dir, p)
    else if (LICENCE_FILE.test(e.name) && !/\.(go|py|sh|tmpl)$/.test(e.name)) yield [p, fs.readFileSync(path.join(dir, p), 'utf8').replaceAll('\r\n', '\n').trim()]
  }
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-go-licences-'))
  /** licence text → the projects it is of */
  const texts = new Map<string, Set<string>>()
  const add = (project: string, text: string) => texts.set(text, (texts.get(text) ?? new Set()).add(project))
  try {
    // Lima and docker/cli publish the sources of everything they compile in
    const sources = {
      lima: [
        `https://github.com/lima-vm/lima/archive/refs/tags/v${deps.lima.version}.tar.gz`,
        `https://github.com/lima-vm/lima/releases/download/v${deps.lima.version}/lima-${deps.lima.version}-go-mod-vendor.tar.gz`,
      ],
      docker: [`https://github.com/docker/cli/archive/refs/tags/v${deps.docker.version}.tar.gz`],
      colima: [`https://github.com/abiosoft/colima/archive/refs/tags/v${deps.colima.version}.tar.gz`],
      go: ['https://github.com/golang/go/raw/refs/tags/go1.26.1/LICENSE'],
    }
    for (const name of ['lima', 'docker', 'colima'] as const) {
      const dir = path.join(tmp, name)
      for (const url of sources[name]) await unpack(url, dir)
      for (const [file, text] of licences(dir)) {
        const vendored = file.split('/vendor/')[1] ?? (file.startsWith('vendor/') ? file.slice(7) : null)
        add(vendored ? path.dirname(vendored) : `github.com/${{ lima: 'lima-vm/lima', docker: 'docker/cli', colima: 'abiosoft/colima' }[name]}`, text)
      }
    }
    // Colima's are listed in its binary; their sources come from Go's module mirror
    const binary = fs.readFileSync(path.join(await dep('colima'), 'colima-Darwin-arm64')).toString('latin1')
    const modules = new Map([...binary.matchAll(/^dep\t([^\t\n]+)\t([^\t\n]+)/gm)].map((m) => [m[1], m[2]]))
    if (modules.size < 10) throw new Error("couldn't read Colima's list of modules")
    const escape = (s: string) => s.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`)
    for (const [mod, version] of modules) {
      const dir = path.join(tmp, 'mod', mod.replaceAll('/', '_'))
      await unpack(`https://proxy.golang.org/${escape(mod)}/@v/${escape(version)}.zip`, dir)
      let found = false
      for (const [, text] of licences(dir)) {
        add(mod, text)
        found = true
      }
      if (!found) throw new Error(`no licence found in ${mod} ${version}`)
    }
    add('The Go standard library', (await (await fetch(sources.go[0])).text()).trim())
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  for (const [text, of] of texts) {
    if (/GNU (AFFERO |LESSER )?GENERAL PUBLIC LICENSE/i.test(text.slice(0, 500))) throw new Error(`a GNU licence, which igor.app can't include: ${[...of].join(', ')}`)
  }
  const blocks = [...texts]
    .map(([text, of]) => ({ of: [...of].sort(), text }))
    .sort((a, b) => (a.of[0] < b.of[0] ? -1 : 1))
    .map((b) => `${b.of.join('\n')}\n\n${b.text}`)
  fs.writeFileSync(GO_LICENCES, `${[goLicencesHeader(), ...blocks].join(`\n\n${'-'.repeat(80)}\n\n`)}\n`)
  console.log(`${GO_LICENCES}: ${blocks.length} licences`)
}

if (import.meta.main) await main()
