// History of the assistants' and shared files, so edits are never scary: agents/ and shared/ of igor's
// home are one local git repository (its git dir is <igor home>/history.git, so nothing in the
// computer can reach or rewrite it; the work tree is igor's home, limited to those two folders by
// pathspecs and an exclude file). A host fs.watch with a ~30 s debounce commits "<who>: <files>":
// 'you' for edits from the web app, an assistant's name when it was the one working there, else
// 'auto' (an editor, the shell). It catches every source: the assistants' shells, the memory tools,
// the web app and the owner's editor.
//
// The git is the Mac's if it has one (most don't: /usr/bin/git is only an offer to install Apple's
// developer tools), else the computer's, run in a throwaway container that sees just these folders
// and the repository, which the VM shares for it. The assistants' own container never does.
//
// A folder with a repository of its own (one an assistant cloned) has no history. Git would go into it as a submodule and do
// what its settings say, programs included, on the Mac. So none is ever in the index, and git is told to ignore them.
import fs from 'node:fs'
import path from 'node:path'
import type { FileVersion } from '@shared/types'
import { paths, settings } from '../config'
import { docker, mountArg, run, type RunOptions, type RunResult } from './docker'

/** folders of igor's home under history */
export const HISTORY_DIRS = ['agents', 'shared'] as const
/** files bigger than this are left out of history */
const MAX_TRACKED_BYTES = 5 * 1024 * 1024
const DEBOUNCE_MS = 30_000
/** a stream of changes still commits at least this often */
const MAX_WAIT_MS = 2 * 60_000
/** an attribution ("you") is kept this long for the next change of that path */
const NOTE_TTL_MS = 5 * 60_000
const MARK = '# --- large files (written by igor) ---'

const EXCLUDE = `# igor's history: only agents/ and shared/ of igor's home (written by igor; edits are replaced)
/*
!/agents/
!/shared/
/agents/*/avatars/
/agents/*/.codex/
/agents/.deleted/
.trash/
*.tmp
.igor-write.*
.DS_Store
node_modules/
.git/
.venv/
__pycache__/
dist/
target/
`

/** folder names never recorded wherever they are (fetched again by a package manager, build output) */
const SKIPPED_DIRS = new Set(['.trash', 'node_modules', '.git', '.venv', '__pycache__', 'dist', 'target'])
/** a lock git left behind (power loss, a git killed from outside) is taken away after this */
const STALE_LOCK_MS = 2 * 60_000

/** a path igor never records (fs.watch events for them are ignored) */
export function ignoredPath(rel: string): boolean {
  const parts = rel.split('/')
  if (!HISTORY_DIRS.includes(parts[0] as (typeof HISTORY_DIRS)[number])) return true
  // an assistant's avatars, the Codex instructions written per session, deleted assistants
  if (parts[0] === 'agents' && (parts[1] === '.deleted' || parts[2] === 'avatars' || parts[2] === '.codex')) return true
  return parts.some(
    (p, i) => (SKIPPED_DIRS.has(p) && i < parts.length - 1) || p === '.trash' || p === '.git' || p === 'node_modules' || p === '.DS_Store' || p.endsWith('.tmp') || p.startsWith('.igor-write.'),
  )
}

/** "<who>: a, b, c +2 more" */
export function commitMessage(who: string, files: string[]): string {
  const shown = files.slice(0, 3).join(', ')
  return `${who}: ${shown}${files.length > 3 ? ` +${files.length - 3} more` : ''}`
}

/** a safe author name ("you", "auto", an assistant's name) */
export const cleanWho = (who: string) =>
  who
    .replace(/[\u0000-\u001f<>]/g, '')
    .trim()
    .slice(0, 60) || 'auto'

/** `git log` output (records split by \x1e, fields by \x1f, then --name-status lines) */
export function parseLog(out: string, rel: string): FileVersion[] {
  const versions: FileVersion[] = []
  for (const rec of out.split('\x1e')) {
    if (!rec.trim()) continue
    const [head, ...rest] = rec.split('\n')
    const [commit, who, at, ...subject] = head.split('\x1f')
    if (!/^[0-9a-f]{40}$/.test(commit ?? '')) continue
    const status = rest.map((l) => l.split('\t')).find((f) => f.length >= 2 && f[f.length - 1] === rel)
    versions.push({ commit, who: who || 'auto', at, message: subject.join('\x1f'), deleted: !!status && status[0].startsWith('D') })
  }
  return versions
}

/** `git status --porcelain=v1 -z` → changed paths (renames: both sides) */
export function parseStatus(out: string): string[] {
  const recs = out.split('\0')
  const paths: string[] = []
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i]
    if (r.length < 4) continue
    const xy = r.slice(0, 2)
    paths.push(r.slice(3))
    if (xy[0] === 'R' || xy[0] === 'C') {
      const from = recs[++i]
      if (from) paths.push(from)
    }
  }
  return paths
}

/** a git that runs here (on macOS /usr/bin/git is a stub until the developer tools are installed) */
export async function findGit(): Promise<string | null> {
  if (process.env.IGOR_GIT === '0') return null
  const candidates = [process.env.IGOR_GIT, '/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git'].filter(Boolean) as string[]
  for (const c of candidates) {
    if (!fs.existsSync(c)) continue
    if (c === '/usr/bin/git' && process.platform === 'darwin') {
      const dev = await run('/usr/bin/xcode-select', ['-p'], { timeoutMs: 5_000 })
      if (dev.code !== 0) continue
    }
    const r = await run(c, ['--version'], { timeoutMs: 10_000 })
    if (r.code === 0 && /git version/.test(r.stdout)) return c
  }
  return null
}

/** runs `git <args>` in igor's home */
export type GitRunner = (args: string[], o: RunOptions) => Promise<RunResult>

/** docker's own exit codes: it couldn't run the container (the VM is off, no image yet) or git in it */
const NOT_RUN = new Set<number | null>([null, 125, 126, 127])

/** arguments of `docker` that run git from the computer's image, on the history and nothing else */
export function computerGitArgs(home: string, image: string, env: Record<string, string>, args: string[]): string[] {
  const binds = [path.join(home, 'history.git'), ...HISTORY_DIRS.map((d) => path.join(home, d))]
  return [
    'run',
    '--rm',
    '-i',
    '--network',
    'none',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--user',
    '1000:1000',
    '--entrypoint',
    'git',
    '--workdir',
    home,
    ...binds.flatMap((b) => ['--mount', mountArg(['type=bind', `source=${b}`, `target=${b}`])]),
    ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    image,
    ...args,
  ]
}

/** the computer's git, or null while there is no image to run it from */
export function computerGit(): GitRunner | null {
  if (!settings().computer.image) return null
  return (args, { env, ...o }) => docker(computerGitArgs(paths.home, settings().computer.image, env ?? {}, args), o)
}

export interface HistoryDeps {
  /** igor's home (the work tree) */
  home: string
  /** the git to use; undefined = look for one at start(); null = none on this Mac */
  git?: string | null
  /** the git to use when the Mac has none; null = not now (start() can be called again) */
  otherGit?(): GitRunner | null
  /** who probably changed this path when nobody said (an assistant working there), or null = 'auto' */
  guessWho?(rel: string): string | null
  log?: { info(m: string): void; warn(m: string, e?: unknown): void }
  debounceMs?: number
  maxWaitMs?: number
}

export function createHistory(deps: HistoryDeps) {
  const gitDir = path.join(deps.home, 'history.git')
  const debounceMs = deps.debounceMs ?? DEBOUNCE_MS
  const maxWaitMs = deps.maxWaitMs ?? MAX_WAIT_MS
  const notes = new Map<string, { who: string; at: number; message?: string }>()
  /** paths seen changing since the last commit, with who changed them (as guessed at that moment) */
  const seen = new Map<string, string>()
  const watchers: fs.FSWatcher[] = []
  let ready = false
  let starting: Promise<void> | null = null
  let runGit: GitRunner | null = null
  let timer: NodeJS.Timeout | null = null
  let firstPendingAt = 0
  let chain: Promise<unknown> = Promise.resolve()
  /** the index may have a repository in it: one an older igor recorded, or a file that became one while it was added */
  let mayHoldRepos = true

  const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
  const git = (args: string[], o: { binary?: boolean; input?: string; head?: number } = {}): Promise<RunResult> =>
    runGit!(
      [
        '--git-dir',
        gitDir,
        '--work-tree',
        deps.home,
        '--literal-pathspecs',
        '-c',
        'core.quotepath=off',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=igor',
        '-c',
        'user.email=igor@localhost',
        ...args,
      ],
      {
        timeoutMs: 60_000,
        head: o.head ?? 4_000_000,
        tail: 0,
        binary: o.binary,
        maxBytes: 8 * 1024 * 1024,
        input: o.input,
        env: GIT_ENV,
      },
    )

  /** one git operation at a time (commits and reads never interleave) */
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = chain.then(fn, fn)
    chain = p.catch(() => {})
    return p
  }

  function writeExclude(large: string[] = []) {
    const file = path.join(gitDir, 'info', 'exclude')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    let prev: string[] = []
    try {
      const cur = fs.readFileSync(file, 'utf8')
      const i = cur.indexOf(MARK)
      if (i >= 0)
        prev = cur
          .slice(i + MARK.length)
          .split('\n')
          .filter(Boolean)
    } catch {}
    const all = [...new Set([...prev, ...large.map((l) => `/${l}`)])].filter((l) => {
      try {
        return fs.statSync(path.join(deps.home, l)).size > MAX_TRACKED_BYTES
      } catch {
        return false
      }
    })
    fs.writeFileSync(file, `${EXCLUDE}${MARK}\n${all.join('\n')}${all.length ? '\n' : ''}`)
  }

  const isFolder = (rel: string) => !!fs.lstatSync(path.join(deps.home, rel), { throwIfNoEntry: false })?.isDirectory()

  /** a note for this path, or for the nearest folder above it (a folder renamed or trashed from the web) */
  function noteFor(rel: string): string | null {
    for (let p = rel; p; p = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '') {
      const n = notes.get(p)
      if (n && Date.now() - n.at < NOTE_TTL_MS) return n.who
    }
    return null
  }

  function whoFor(rel: string): string {
    const n = noteFor(rel)
    if (n) return n
    const s = seen.get(rel)
    if (s) return s
    try {
      return deps.guessWho?.(rel) ?? 'auto'
    } catch {
      return 'auto'
    }
  }

  /** paths as NUL-separated pathspecs on stdin (no argv limit for big trees) */
  const pathspecArgs = ['--pathspec-from-file=-', '--pathspec-file-nul']
  const pathspecInput = (files: string[]) => files.join('\0')

  /**
   * igor is the only writer and serial() orders every operation, so an index.lock older than a
   * couple of minutes is one a dead git left behind: without this, every add would fail for good.
   */
  function clearStaleLock() {
    const lock = path.join(gitDir, 'index.lock')
    try {
      if (Date.now() - fs.statSync(lock).mtimeMs > STALE_LOCK_MS) {
        fs.rmSync(lock, { force: true })
        deps.log?.warn('history: removed a stale index.lock')
      }
    } catch {}
  }

  const status = (...more: string[]) => git(['status', '--porcelain=v1', '-z', '--ignore-submodules=all', ...more, '--', ...HISTORY_DIRS])

  /** take repositories out of the index (neither command looks at the files) */
  async function dropRepos(): Promise<boolean> {
    const all = await git(['ls-files', '--stage', '-z'], { head: 100_000_000 })
    const repos = all.stdout.split('\0').flatMap((l) => (l.startsWith('160000 ') ? [l.slice(l.indexOf('\t') + 1)] : []))
    const dropped = all.code !== 0 || !repos.length ? all : await git(['update-index', '--force-remove', '-z', '--stdin'], { input: repos.join('\0') + '\0' })
    mayHoldRepos = dropped.code !== 0
    if (mayHoldRepos) deps.log?.warn(`history: git could not look for repositories: ${dropped.stderr.slice(0, 300)}`)
    return !mayHoldRepos
  }

  /** commit what changed under agents/ and shared/, one commit per author */
  async function commitPending(): Promise<number> {
    if (!ready) return 0
    clearStaleLock()
    if (mayHoldRepos && !(await dropRepos())) return 0
    const st = await status('--untracked-files=all')
    if (st.code !== 0) {
      deps.log?.warn(`history: git status failed: ${st.stderr.slice(0, 300)}`)
      return 0
    }
    // it lists files; a folder is one with a repository of its own
    let changed = parseStatus(st.stdout).filter((p) => !ignoredPath(p) && !isFolder(p))
    const large = changed.filter((p) => {
      try {
        return fs.statSync(path.join(deps.home, p)).size > MAX_TRACKED_BYTES
      } catch {
        return false
      }
    })
    if (large.length) {
      writeExclude(large)
      changed = changed.filter((p) => !large.includes(p))
      await git(['rm', '-q', '--cached', '--ignore-unmatch', ...pathspecArgs], { input: pathspecInput(large) })
    }
    if (!changed.length) {
      seen.clear()
      return 0
    }
    const groups = new Map<string, string[]>()
    for (const p of changed) {
      const who = whoFor(p)
      groups.set(who, [...(groups.get(who) ?? []), p])
    }
    let commits = 0
    /** paths whose change is recorded (or had nothing to record): their attribution is used up */
    const done: string[] = []
    for (const [who, files] of groups) {
      const name = cleanWho(who)
      const add = await git(['add', '-A', ...pathspecArgs], { input: pathspecInput(files) })
      if (!(await dropRepos())) return commits
      if (add.code !== 0) {
        deps.log?.warn(`history: git add failed: ${add.stderr.slice(0, 300)}`)
        continue
      }
      const [message, ...others] = new Set(files.map((f) => notes.get(f)?.message))
      const msg = message && !others.length ? message : commitMessage(name, files)
      const c = await git(['commit', '-q', '--no-verify', '--author', `${name} <igor@localhost>`, '-m', msg])
      if (c.code === 0) {
        commits++
        done.push(...files)
      } else if (/nothing to commit|no changes added/i.test(c.stdout + c.stderr)) done.push(...files)
      else {
        deps.log?.warn(`history: git commit failed: ${(c.stderr || c.stdout).slice(0, 300)}`)
        // unstage, so the next author's commit doesn't carry these files
        await git(['reset', '-q', ...pathspecArgs], { input: pathspecInput(files) })
      }
    }
    for (const p of done) {
      seen.delete(p)
      notes.delete(p)
    }
    return commits
  }

  function schedule() {
    const now = Date.now()
    if (!firstPendingAt) firstPendingAt = now
    if (timer) clearTimeout(timer)
    const wait = Math.max(0, Math.min(debounceMs, firstPendingAt + maxWaitMs - now))
    timer = setTimeout(() => {
      timer = null
      firstPendingAt = 0
      void serial(() => commitPending()).catch((e) => deps.log?.warn('history: commit failed', e))
    }, wait)
    timer.unref?.()
  }

  function onEvent(dir: string, filename: string | Buffer | null) {
    if (!filename) return schedule()
    const rel = `${dir}/${String(filename).split(path.sep).join('/')}`
    if (ignoredPath(rel)) return
    if (!seen.has(rel)) seen.set(rel, whoFor(rel))
    schedule()
  }

  /**
   * A repository git can't read anymore (a bad HEAD or missing objects after a crash) is moved
   * aside to history.git.broken-<time> and a new one is started; a broken index is just dropped.
   */
  async function setAsideIfBroken() {
    clearStaleLock()
    let st = await status()
    if (st.code === 0) return
    if (/index/i.test(st.stderr)) {
      fs.rmSync(path.join(gitDir, 'index'), { force: true })
      st = await status()
      if (st.code === 0) return
    }
    // git itself didn't run: that says nothing about the repository
    if (NOT_RUN.has(st.code)) throw new Error(st.stderr || "git didn't run")
    const aside = `${gitDir}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`
    // its contents, not the folder: the VM shares that very folder
    fs.mkdirSync(aside)
    for (const n of fs.readdirSync(gitDir)) fs.renameSync(path.join(gitDir, n), path.join(aside, n))
    deps.log?.warn(`history: the repository was broken (${st.stderr.trim().split('\n').pop()?.slice(0, 200)}); moved it to ${path.basename(aside)} and started a new one`)
  }

  async function begin(): Promise<void> {
    const bin = deps.git === undefined ? await findGit().catch(() => null) : deps.git
    runGit = bin ? (args, o) => run(bin, args, o) : (deps.otherGit?.() ?? null)
    if (!runGit) {
      deps.log?.info(`no git yet: file history is off${deps.otherGit ? " until the computer's can be used" : ''}`)
      return
    }
    try {
      for (const d of HISTORY_DIRS) fs.mkdirSync(path.join(deps.home, d), { recursive: true })
      fs.mkdirSync(gitDir, { recursive: true })
      if (fs.existsSync(path.join(gitDir, 'HEAD'))) await setAsideIfBroken()
      if (!fs.existsSync(path.join(gitDir, 'HEAD'))) {
        const init = await runGit(['init', '-q', '--bare', gitDir], { timeoutMs: 30_000, env: GIT_ENV })
        if (init.code !== 0) throw new Error(init.stderr || 'git init failed')
        // a bare repo used with a work tree: core.bare off so status/add work
        await git(['config', 'core.bare', 'false'])
        await git(['config', 'core.autocrlf', 'false'])
      }
      writeExclude()
      ready = true
      await serial(() => commitPending())
      for (const d of HISTORY_DIRS) {
        try {
          watchers.push(fs.watch(path.join(deps.home, d), { recursive: true }, (_e, f) => onEvent(d, f)))
        } catch (e) {
          deps.log?.warn(`history: can't watch ${d}`, e)
        }
      }
      deps.log?.info(`file history is on${bin ? '' : " (with the computer's git)"}`)
    } catch (e) {
      ready = false
      deps.log?.warn('history is off: git could not set up its repository', e)
    }
  }

  const history = {
    /** history is kept (git found and the repository ready) */
    available: () => ready,

    /** turn it on if there's a git; call it again when there may be one now (the computer came up) */
    start(): Promise<void> {
      starting ??= (ready ? history.flush().then(() => {}) : begin()).finally(() => {
        starting = null
      })
      return starting
    },

    stop() {
      for (const w of watchers.splice(0)) w.close()
      if (timer) clearTimeout(timer)
      timer = null
    },

    /** the next change of these paths (relative to igor's home) is attributed to `who`, and called `message` */
    note(rels: string[], who: string, message?: string) {
      for (const r of rels) notes.set(r, { who, at: Date.now(), message })
    },

    /** commit pending changes now */
    flush: () => serial(() => commitPending()),

    /** commit these paths now, as `who`, with `message` (a revert). One that's under way may be the one that takes them. */
    commitNow(rels: string[], who: string, message: string) {
      history.note(rels, who, message)
      return history.flush()
    },

    /** versions of one file, newest first */
    async versions(rel: string, limit = 100): Promise<FileVersion[]> {
      if (!ready) return []
      return serial(async () => {
        await commitPending()
        const r = await git(['log', `-n${limit}`, '--format=%x1e%H%x1f%an%x1f%aI%x1f%s', '--name-status', '--no-renames', '--', rel])
        return r.code === 0 ? parseLog(r.stdout, rel) : []
      })
    },

    /** unified diff of one file in one version (against the version before) */
    async diff(rel: string, commit: string): Promise<string> {
      if (!ready || !/^[0-9a-f]{7,40}$/.test(commit)) return ''
      return serial(async () => {
        const r = await git(['show', '--format=', '--no-color', '--no-ext-diff', '--no-renames', '-U3', commit, '--', rel])
        if (r.code !== 0) throw new Error('That version was not found.')
        return r.stdout.length > 400_000 ? `${r.stdout.slice(0, 400_000)}\n… (cut)` : r.stdout
      })
    },

    /** the file's content as of that version (a version that deleted it: the content just before) */
    async contentAt(rel: string, commit: string): Promise<Buffer | null> {
      if (!ready || !/^[0-9a-f]{7,40}$/.test(commit)) return null
      return serial(async () => {
        let r = await git(['show', `${commit}:${rel}`], { binary: true })
        if (r.code !== 0) r = await git(['show', `${commit}^:${rel}`], { binary: true })
        return r.code === 0 ? (r.bytes ?? Buffer.alloc(0)) : null
      })
    },
  }
  return history
}

export type History = ReturnType<typeof createHistory>
