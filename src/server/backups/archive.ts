// One backup: a .tar.gz of igor's home, encrypted with age (https://age-encryption.org) for the recovery key. Nobody needs
// igor to open one: `age -d <file> | tar -xz` asks for the key, dashes included.
import { createHash, randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { backup as copyDatabase, DatabaseSync } from 'node:sqlite'
import { Decrypter, Encrypter } from 'age-encryption'
import { HOME, paths } from '../config'
import { DATA_VERSION, NewerDataError } from '../db'

/** Something to tell the owner, in plain words. */
export class BackupError extends Error {}
export class WrongKeyError extends BackupError {
  override message = 'That recovery key doesn’t open this backup.'
}

/**
 * What a backup leaves out, and what stays as it is when one is restored: this machine's own (its keys, its VM, who runs),
 * what can be fetched again, and igor's Matrix sessions. Those can't go back to how they were yesterday without losing
 * messages, so on another Mac each account is signed in to again.
 */
const STAYS = ['backups', 'before-restore', 'cache', 'channels', 'connectors.pids', 'docker', 'logs', 'restore', 'runtime', 'secrets/local-key', 'secrets/screen-password', 'vm', 'voice']
/** (`server.`: the lock and where igor is, with what SQLite and a write that is under way put beside them) */
export const stays = (rel: string) => STAYS.includes(rel) || /^(server\.|boo\.igor\.server.*\.plist$|connectors\/[^/]+\/runtime$)/.test(rel)

/** the assistants' working folders, as they were in their computer */
export const WORKSPACE = 'workspace.tar.gz'
const MANIFEST = 'backup.json'

export interface Manifest {
  /** the home it was made from: the database has whole paths */
  home: string
}

// ── the recovery key ─────────────────────────────────────────────────────────

/** without I, L, O and U, which are read wrong */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const grouped = (s: string) => s.match(/.{1,4}/g)?.join('-') ?? ''

/** 120 random bits: "K7QM-2XPA-…" */
export const newKey = () => grouped(Array.from(randomBytes(24), (b) => LETTERS[b % 32]).join(''))
/** as somebody typed it */
export const readKey = (typed: string) =>
  grouped(
    typed
      .toUpperCase()
      .replace(/[^0-9A-Z]/g, '')
      .replaceAll('O', '0')
      .replace(/[IL]/g, '1'),
  )

// ── file names ───────────────────────────────────────────────────────────────

/** Part of a backup's name: which key opens it, so igor touches only its own in a folder that several share. */
export const tagOf = (key: string) => createHash('sha256').update(`igor backup ${key}`).digest('hex').slice(0, 6)
const NAME = /^igor-(\d{4})-(\d\d)-(\d\d)-(\d\d)(\d\d)-([0-9a-f]{6})\.tar\.gz\.age$/

export function nameFor(key: string, at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `igor-${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}-${tagOf(key)}.tar.gz.age`
}

export function parseName(name: string): { at: Date; tag: string } | null {
  const m = NAME.exec(name)
  return m && { at: new Date(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!), tag: m[6]! }
}

/**
 * Of these backups of one key, the ones that can go. Those of the last week all stay: right after going back to an older one, or
 * with two igors that have the same key, today's last isn't always the best. Then there are the last of each of the last 7 days
 * that have one, and of the last 4 weeks.
 */
export function tooOld(names: string[], now: number): string[] {
  const kept = new Set<string>()
  const newestFirst = names.flatMap((name) => ({ name, at: parseName(name)?.at })).filter((b): b is { name: string; at: Date } => !!b.at)
  newestFirst.sort((a, b) => b.at.getTime() - a.at.getTime())
  // days since 1970 on the clock here; that was a Thursday, and weeks start on Monday
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000
  for (const [most, period] of [
    [7, day],
    [4, (d: Date) => Math.floor((day(d) + 3) / 7)],
  ] as const) {
    const seen = new Set<number>()
    for (const b of newestFirst) {
      if (seen.size === most) break
      if (!seen.has(period(b.at))) kept.add(b.name)
      seen.add(period(b.at))
    }
  }
  return newestFirst.filter((b) => !kept.has(b.name) && now - b.at.getTime() > 7 * 86_400_000).map((b) => b.name)
}

// ── making and opening one ───────────────────────────────────────────────────

export const short = (p: string) => (p.startsWith(`${HOME}/`) ? `~${p.slice(HOME.length)}` : p)

/** What the system said no with, in plain words. `where`: the file or folder it is about. */
export function explain(e: unknown, where: string): Error {
  if (e instanceof BackupError) return e
  const { code, message = String(e) } = e as NodeJS.ErrnoException
  if (code === 'ENOSPC' || code === 'EDQUOT' || /No space left/i.test(message)) return new BackupError('The disk is full.')
  if (code === 'EPERM' || code === 'EACCES')
    return new BackupError(`igor isn’t allowed into ${short(where)}.${process.platform === 'darwin' ? ' Allow it in System Settings, Privacy & Security, Files and Folders.' : ''}`)
  if (code === 'EROFS') return new BackupError(`${short(where)} can’t be written to.`)
  if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ENXIO' || code === 'EIO') return new BackupError(`Can’t reach ${short(where)}.`)
  return new BackupError(message)
}

function tar(args: string[], stdio: ['ignore', 'pipe', 'pipe'] | ['pipe', 'ignore', 'pipe']) {
  // no ._files beside the real ones
  const child = spawn('tar', args, { stdio, env: { ...process.env, COPYFILE_DISABLE: '1' } })
  let said = ''
  child.stderr!.on('data', (d) => (said = `${said}${d}`.slice(-2_000)))
  const ended = new Promise<{ code: number | null; said: string }>((resolve, reject) => child.on('error', reject).on('close', (code) => resolve({ code, said: said.trim() })))
  ended.catch(() => {})
  return { child, ended }
}

/**
 * What goes into a backup, spelled out where part of a folder stays. tar's own `--exclude` matches anywhere, so it would also
 * leave out an assistant's "secrets/local-key".
 */
async function contents(dir = ''): Promise<string[]> {
  const all: string[] = []
  for (const e of await fs.promises.readdir(path.join(paths.home, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name)
    if (stays(rel) || rel.startsWith('igor.db')) continue
    if (e.isDirectory() && /^(secrets|connectors(\/[^/]+)?)$/.test(rel)) all.push(...(await contents(rel)))
    else all.push(rel)
  }
  return all
}

/** What a Mac keeps beside a file on other disks, and in its zips. macOS' tar takes one for a part of that file, and then can't open its own archive. */
const MAC_EXTRA = '._'

/** Every file in these, by its path in the home; a folder that can't be read counts as one. */
async function filesIn(names: string[]): Promise<string[]> {
  const all: string[] = []
  for (const rel of names) {
    if (path.basename(rel).startsWith(MAC_EXTRA)) continue
    const at = path.join(paths.home, rel)
    const st = await fs.promises.lstat(at).catch(() => null)
    if (st?.isFile() || st?.isSymbolicLink()) all.push(rel)
    if (!st?.isDirectory()) continue
    const within = await fs.promises.readdir(at).catch(() => null)
    if (within) for (const f of await filesIn(within.map((n) => path.join(rel, n)))) all.push(f)
    else all.push(`${rel}/`)
  }
  return all
}

/** Which of these files an opened backup doesn't have, although they are still in the home (tar only mentions it). */
export function missingFrom(opened: string, files: string[]): string[] {
  const isIn = (dir: string, rel: string) => !!fs.lstatSync(path.join(dir, rel), { throwIfNoEntry: false })
  return files.filter((rel) => (rel.endsWith('/') || !isIn(opened, rel)) && isIn(paths.home, rel))
}

/**
 * Write igor's home as it is now to `file`. The database comes first, by SQLite's own means, and the files after it, so what it
 * speaks of is there. `scratch` is an empty folder; what is in it already goes into the backup, too (WORKSPACE).
 */
export async function writeBackup(o: { db: DatabaseSync; key: string; file: string; scratch: string }): Promise<{ said: string; files: string[] }> {
  await copyDatabase(o.db, path.join(o.scratch, 'igor.db'))
  const manifest: Manifest = { home: paths.home }
  await fs.promises.writeFile(path.join(o.scratch, MANIFEST), JSON.stringify(manifest))
  const made = await fs.promises.readdir(o.scratch)
  const rest = (await contents()).filter((n) => !made.includes(n))
  const files = await filesIn(rest)
  const inside = (names: string[]) => names.map((n) => `./${n}`)
  const { child, ended } = tar(['-czf', '-', `--exclude=${MAC_EXTRA}*`, '-C', o.scratch, ...inside(made), '-C', paths.home, ...inside(rest)], ['ignore', 'pipe', 'pipe'])
  try {
    const age = new Encrypter()
    age.setPassphrase(o.key)
    const encrypted = await age.encrypt(Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>)
    await pipeline(Readable.fromWeb(encrypted as Parameters<typeof Readable.fromWeb>[0]), fs.createWriteStream(o.file, { mode: 0o600 }))
  } catch (e) {
    child.kill()
    throw e
  }
  // 1: a file changed or went while it was read, or couldn't be. What matters is what's in the backup (missingFrom).
  const { code, said } = await ended
  if (code !== 0 && code !== 1) throw new BackupError(`The backup didn’t finish: ${said || `tar ended with ${code}`}`)
  return { said, files }
}

const DAMAGED = 'This backup is damaged, or isn’t one of igor’s.'

/** Unpack a backup into `into`, an empty folder, and see that it's all right. Throws a BackupError that says why not. */
export async function openBackup(file: string, key: string, into: string): Promise<Manifest> {
  const encrypted = await fs.promises.open(file).catch((e) => Promise.reject(explain(e, file)))
  // the disk or the synced folder didn't give it, or what it gave isn't right
  const problem = (e: NodeJS.ErrnoException) => (typeof e.errno === 'number' && e.code !== 'EPIPE' ? explain(e, file) : new BackupError(DAMAGED))
  try {
    const age = new Decrypter()
    age.addPassphrase(key)
    const source = Readable.toWeb(encrypted.createReadStream({ autoClose: false })) as ReadableStream<Uint8Array>
    const plain = await age.decrypt(source).catch((e) => {
      throw /no identity matched/i.test(String(e)) ? new WrongKeyError() : problem(e)
    })
    const { child, ended } = tar(['-xzf', '-', '-C', into], ['pipe', 'ignore', 'pipe'])
    const failed = await pipeline(Readable.fromWeb(plain as Parameters<typeof Readable.fromWeb>[0]), child.stdin!).then(() => null, problem)
    const { code, said } = await ended
    if (/No space left/i.test(said)) throw new BackupError('The disk is full.')
    if (failed || code !== 0) throw failed ?? new BackupError(DAMAGED)
  } finally {
    await encrypted.close()
  }
  let manifest: Manifest
  try {
    manifest = JSON.parse(await fs.promises.readFile(path.join(into, MANIFEST), 'utf8'))
    await fs.promises.rm(path.join(into, MANIFEST))
    withDb(path.join(into, 'igor.db'), (db) => {
      if ((db.prepare('PRAGMA quick_check').get() as { quick_check: string }).quick_check !== 'ok') throw new Error('not ok')
    })
  } catch {
    throw new BackupError(DAMAGED)
  }
  if (withDb(path.join(into, 'igor.db'), (db) => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version) > DATA_VERSION) throw new BackupError(new NewerDataError().message)
  return manifest
}

export function withDb<T>(file: string, fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(file)
  try {
    return fn(db)
  } finally {
    db.close()
  }
}
