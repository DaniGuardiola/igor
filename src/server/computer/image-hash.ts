// The computer image's version: igor-computer:<sha12>, a content hash of the build context: computer/
// minus what computer/.dockerignore leaves out (runtime/ is mounted read-only at run time, test.sh
// runs on the host), so only a change that reaches the image makes a new one. The host uses it to
// pull or build, the GitHub Action to publish, so a published tag always matches a local build.
//
// Imports builtins only, so it also runs without dependencies: `bun src/server/computer/image-hash.ts`
// prints the sha12 (the Action does this).
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/** local image name; the tag is the sha12 */
export const IMAGE_NAME = 'igor-computer'
/** where the GitHub Action publishes prebuilt images (ghcr.io/<lowercase repo owner>/igor-computer) */
export const IMAGE_REPO = 'ghcr.io/daniguardiola/igor-computer'

/** always left out, with or without a .dockerignore: runtime/ is mounted, never built in */
const ALWAYS_EXCLUDED = ['runtime', '.dockerignore', '**/.DS_Store']

/**
 * computer/.dockerignore's patterns, in the subset it uses: `name` or `dir/name` (that path from the
 * top, and everything under it), and a name after a leading double-star segment (that name anywhere).
 * Anything fancier throws, so the hash and the build context can't drift apart unnoticed.
 */
export function ignorePatterns(repoRoot: string): string[] {
  let text = ''
  try {
    text = fs.readFileSync(path.join(repoRoot, 'computer', '.dockerignore'), 'utf8')
  } catch {}
  const pats = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.replace(/^\/+|\/+$/g, ''))
  for (const p of pats) {
    if (!/^(\*\*\/)?[\w.@+-]+(\/[\w.@+-]+)*$/.test(p)) throw new Error(`computer/.dockerignore: unsupported pattern "${p}" (image-hash.ts understands names, paths and **/name)`)
  }
  return [...new Set([...ALWAYS_EXCLUDED, ...pats])]
}

function ignored(rel: string, pats: string[]): boolean {
  const base = rel.slice(rel.lastIndexOf('/') + 1)
  return pats.some((p) => (p.startsWith('**/') ? base === p.slice(3) : rel === p || rel.startsWith(`${p}/`)))
}

/** The files that make up the image (its build context), relative to computer/ with `/` separators, sorted by code unit. */
export function imageFiles(repoRoot: string): string[] {
  const root = path.join(repoRoot, 'computer')
  const pats = ignorePatterns(repoRoot)
  const out: string[] = []
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name
      if (ignored(r, pats)) continue
      if (e.isDirectory()) walk(r)
      else if (e.isFile() || e.isSymbolicLink()) out.push(r)
    }
  }
  walk('')
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

/**
 * First 12 hex characters of a sha256 over every image file, in imageFiles() order, each fed as
 * `<path>\0<byte length>\0<bytes>` (a symlink as its target text). File modes don't count.
 */
export function imageHash(repoRoot: string): string {
  const root = path.join(repoRoot, 'computer')
  const h = createHash('sha256')
  for (const rel of imageFiles(repoRoot)) {
    const abs = path.join(root, rel)
    const bytes = fs.lstatSync(abs).isSymbolicLink() ? Buffer.from(fs.readlinkSync(abs)) : fs.readFileSync(abs)
    h.update(`${rel}\0${bytes.length}\0`)
    h.update(bytes)
  }
  return h.digest('hex').slice(0, 12)
}

/** `igor-computer:<sha12>` */
export function imageTag(repoRoot: string): string {
  return `${IMAGE_NAME}:${imageHash(repoRoot)}`
}

/**
 * The published image repository: settings computer.imageRepo (a fork that publishes its own), else
 * $IGOR_IMAGE_REPO, else IMAGE_REPO.
 */
export function imageRepo(env: NodeJS.ProcessEnv = process.env, setting = ''): string {
  return setting.trim() || env.IGOR_IMAGE_REPO?.trim() || IMAGE_REPO
}

/** computer/versions.lock as a map (KEY=value lines; `#` lines and blanks skipped). */
export function readVersionsLock(repoRoot: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of fs.readFileSync(path.join(repoRoot, 'computer', 'versions.lock'), 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(\S*)\s*$/)
    if (m) out[m[1]] = m[2]
  }
  return out
}

if (import.meta.main) {
  process.stdout.write(`${imageHash(process.argv[2] ?? path.resolve(import.meta.dirname, '../../..'))}\n`)
}
