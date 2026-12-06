// The programs igor.app brings along, from their projects' own release files: pinned, checked against
// these checksums and unpacked into .deps/ (once; a changed pin fetches again). Apple silicon only.
//
// Changing a version: update it and its sha256, run scripts/app/go-licences.ts (bun-licences.ts for Bun), which
// rewrites the .txt beside it, and check the computer still starts from nothing.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const ROOT = path.resolve(import.meta.dirname, '../..')
const DEPS = path.join(ROOT, '.deps')

export interface Dep {
  version: string
  url: string
  sha256: string
}

const LIMA = '2.3.0'
const COLIMA = '0.10.3'
const DOCKER = '29.10.1'
// also "packageManager" in package.json, which is the version igor is built and tested with
const BUN = '1.4.5'

export const deps = {
  // what igor's server and command run on, and connectors from npm where there is no Node.js
  bun: {
    version: BUN,
    url: `https://github.com/oven-sh/bun/releases/download/bun-v${BUN}/bun-darwin-aarch64.zip`,
    sha256: 'b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10',
  },
  // runs the computer's VM on Apple's Virtualization framework
  lima: {
    version: LIMA,
    url: `https://github.com/lima-vm/lima/releases/download/v${LIMA}/lima-${LIMA}-Darwin-arm64.tar.gz`,
    sha256: 'b7af444bd8f91d3c307477e562f2cf3bd7595d62b9429185e4fa841563578cfc',
  },
  // sets that VM up with Docker in it
  colima: {
    version: COLIMA,
    url: `https://github.com/abiosoft/colima/releases/download/v${COLIMA}/colima-Darwin-arm64`,
    sha256: '980ad8bf61a4ca370243f4cb41401a61276dcd2c2502bee7b9b86f9250169f34',
  },
  // talks to it
  docker: {
    version: DOCKER,
    url: `https://download.docker.com/mac/static/stable/aarch64/docker-${DOCKER}.tgz`,
    sha256: 'c4fc3a3afe720b76a23d499a8f43d5b9774a09f7b85f1af75d9005b32a7b2cf4',
  },
} satisfies Record<string, Dep>

/** Download a pinned file, or fail. */
export async function fetchPinned(d: Dep): Promise<Buffer> {
  console.log(`downloading ${d.url}`)
  const res = await fetch(d.url)
  if (!res.ok) throw new Error(`${d.url}: ${res.status} ${res.statusText}`)
  const bytes = Buffer.from(await res.arrayBuffer())
  const got = createHash('sha256').update(bytes).digest('hex')
  if (got !== d.sha256) throw new Error(`${d.url} has changed: its sha256 is ${got}, not ${d.sha256}`)
  return bytes
}

/** The folder with a dependency's files (a tarball's own top folder is dropped when it has one). */
export async function dep(name: keyof typeof deps): Promise<string> {
  const d = deps[name]
  const dir = path.join(DEPS, `${name}-${d.version}`)
  const done = path.join(dir, '.sha256')
  if (fs.existsSync(done) && fs.readFileSync(done, 'utf8') === d.sha256) return dir
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const bytes = await fetchPinned(d)
  const file = path.join(dir, path.basename(d.url))
  fs.writeFileSync(file, bytes)
  // macOS's tar reads zip files too
  if (/\.(tgz|tar\.\w+|zip)$/.test(file)) {
    execFileSync('/usr/bin/tar', ['-xf', file, '-C', dir, ...(name === 'lima' ? [] : ['--strip-components', '1'])])
    fs.rmSync(file)
  } else fs.chmodSync(file, 0o755)
  fs.writeFileSync(done, d.sha256)
  return dir
}
