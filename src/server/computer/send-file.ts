// send_to_user's file paths beyond igor's files folder. The computer mounts igor's agents/, shared/ and files/
// at the same absolute path, so a path the agent sees there is the same file on the Mac: files/ is
// sent in place, agents/ and shared/ are copied into files/ (a sent file can later be deleted with
// its message; the agent's own files must not go with it). Other paths in the computer (/config/…,
// /tmp/…) are copied out with `docker cp`.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { paths, settings } from '../config'
import { docker, exec, workspaceDir } from './docker'

export const SEND_FILE_MAX = 100 * 1024 * 1024
/** where in the computer files can be taken from (besides the mounted folders) */
const COMPUTER_ROOTS = ['/config', '/tmp']

/** a file name safe for igor's files folder */
export const safeName = (name: string) =>
  path
    .basename(name)
    .replace(/[^\w.\- ()]/g, '_')
    .slice(0, 120) || 'file'

const inside = (p: string, root: string) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep)

export type Located =
  /** a host path igor's files folder holds (or a mounted folder holds) */
  | { kind: 'files' | 'mounted'; path: string }
  /** a path only the computer has */
  | { kind: 'computer'; path: string }
  | { kind: 'none' }

/**
 * Where a file path for send_to_user lives. `~` is the computer's home (/config); a relative path is in the
 * agent's workspace on the computer. Pure: no file system access.
 */
export function locate(ref: string, agentSlug: string): Located {
  let p = ref.trim().replace(/^~(?=\/|$)/, '/config')
  if (!p) return { kind: 'none' }
  if (!path.posix.isAbsolute(p)) p = path.posix.join(workspaceDir(agentSlug), p)
  p = path.posix.normalize(p)
  if (inside(p, path.resolve(paths.files))) return { kind: 'files', path: p }
  if (inside(p, path.resolve(paths.agents)) || inside(p, path.resolve(paths.shared))) return { kind: 'mounted', path: p }
  if (COMPUTER_ROOTS.some((r) => inside(p, r))) return { kind: 'computer', path: p }
  return { kind: 'none' }
}

/** a folder of its own: the file is sent by its own name */
function destFor(threadId: string, name: string): string {
  const dir = path.join(paths.files, threadId.replace(/[^A-Za-z0-9_-]/g, '') || 'sent', randomUUID())
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, safeName(name))
}

/** Copy a file of agents/ or shared/ into igor's files folder (realpath must stay inside those folders). */
function copyMounted(p: string, threadId: string): { path: string } | { error: string } {
  let real: string
  try {
    real = fs.realpathSync(p)
  } catch {
    return { error: `No file at ${p}.` }
  }
  const roots = [paths.agents, paths.shared].map((r) => {
    try {
      return fs.realpathSync(r)
    } catch {
      return path.resolve(r)
    }
  })
  if (!roots.some((r) => inside(real, r))) return { error: `"${p}" points outside igor's folders.` }
  const st = fs.statSync(real)
  if (!st.isFile()) return { error: `${p} is not a file.` }
  if (st.size > SEND_FILE_MAX) return { error: `${path.basename(real)} is ${(st.size / 1024 / 1024).toFixed(0)} MB; the limit is 100 MB.` }
  const dest = destFor(threadId, real)
  fs.copyFileSync(real, dest)
  return { path: dest }
}

/** Copy a file out of the computer into igor's files folder. */
async function copyFromComputer(p: string, threadId: string, signal?: AbortSignal): Promise<{ path: string } | { error: string }> {
  const info = await exec(['bash', '-c', 'f=$(realpath -e -- "$1") && [ -f "$f" ] && stat -c %s -- "$f" && printf "%s" "$f"', '_', p], {
    timeoutMs: 15_000,
    cwd: '/config',
    signal,
  })
  if (info.code !== 0) {
    if (/No such container|is not running|Cannot connect/i.test(info.stderr)) return { error: `The computer isn't answering right now, so ${p} can't be sent. Try again in a minute.` }
    return { error: `No such file on the computer: ${p}` }
  }
  const [sizeLine, ...rest] = info.stdout.split('\n')
  const real = rest.join('\n').trim()
  const size = Number(sizeLine)
  if (!real || !Number.isFinite(size)) return { error: `Couldn't read ${p} on the computer.` }
  // a link into a mounted folder: that file is on the Mac already
  const again = locate(real, '')
  if (again.kind === 'files') return { path: real }
  if (again.kind === 'mounted') return copyMounted(real, threadId)
  if (size > SEND_FILE_MAX) return { error: `${path.basename(real)} is ${(size / 1024 / 1024).toFixed(0)} MB; the limit is 100 MB.` }
  const dest = destFor(threadId, real)
  const cp = await docker(['cp', '-L', `${settings().computer.container}:${real}`, dest], { timeoutMs: 120_000, signal })
  if (cp.code !== 0 || !fs.existsSync(dest)) {
    fs.rmSync(dest, { force: true })
    return { error: `Couldn't copy ${path.basename(real)} from the computer: ${cp.stderr.trim() || 'unknown error'}` }
  }
  return { path: dest }
}

/**
 * A path send_to_user can't take as it is: copy it into igor's files folder and return the copy. null
 * when igor's own resolution (file ids, files/ paths) is all there is to it.
 */
export async function fileToSend(ref: string, o: { agentSlug: string; threadId: string; signal?: AbortSignal }): Promise<{ path: string } | { error: string } | null> {
  const where = locate(ref, o.agentSlug)
  if (where.kind === 'mounted') return copyMounted(where.path, o.threadId)
  if (where.kind === 'computer') return copyFromComputer(where.path, o.threadId, o.signal)
  return null
}
