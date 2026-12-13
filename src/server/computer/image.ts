// The computer's image: which one it should run, getting it (pull the prebuilt one from GHCR, or
// build it here when that fails, except in the app), testing it before use, adopting it, keeping the previous one for a
// one-click rollback, and pruning the rest. Recreating the container is computer.ts's job (only
// when idle). Docker is injected, so the decisions are tested without it.
import type { RunOptions, RunResult } from './docker'
import { IMAGE_NAME } from './image-hash'
import { pullClock, pullText, type PullProgress } from './pull'
import { LOG_SAYS_WHY } from './vm'

/** local repository of the computer images: igor-computer:<sha12>, igor-computer:previous */
export const LOCAL_REPO = IMAGE_NAME
export const PREVIOUS_TAG = `${LOCAL_REPO}:previous`
export const localTag = (hash: string) => `${LOCAL_REPO}:${hash}`
/** the published image for a hash; imageRepo is the full repository (ghcr.io/<owner>/igor-computer) */
export const remoteRef = (imageRepo: string, hash: string) => `${imageRepo}:${hash}`

/** how often the health tick looks for a new image (hashing computer/**) */
export const IMAGE_POLL_MS = 10 * 60_000

/** a failed image is retried after this long (or when the code changes, or on request) */
export const RETRY_FAILED_MS = 6 * 60 * 60_000
/** with no working image yet (fresh install) a failure is retried sooner: 10 min, doubling up to RETRY_FAILED_MS */
export const FIRST_RETRY_MS = 10 * 60_000

/**
 * A tag the registry doesn't have yet is most likely still being built by the GitHub Action (up to
 * ~2.5 h after a push), so igor waits this long for it before building it here.
 */
export const PUBLISH_GRACE_MS = 3 * 60 * 60_000
/** pull attempts on a network error (a retry resumes from the layers already fetched) */
export const PULL_ATTEMPTS = 3
/** a download's progress is shown at most this often */
const PROGRESS_EVERY_MS = 1_000

export type ImagePhase = 'idle' | 'checking' | 'pulling' | 'building' | 'testing'

export interface ImageState {
  /** the tested image in use (settings computer.image), '' before the first one */
  current: string
  /** the image the code on disk asks for (igor-computer:<sha12>), null until known */
  desired: string | null
  /** an image to roll back to exists */
  previous: boolean
  phase: ImagePhase
  /** a line about the phase's progress ("step 5/14", "1.1 of 2.4 GB") */
  progress: string | null
  /** how much of the download is done, 0–1; null when that isn't known */
  fraction: number | null
  /** how long the download still takes */
  secondsLeft: number | null
  /** why the last attempt failed (shown until an attempt succeeds) */
  error: string | null
  /** something the owner should know that isn't a failure (waiting for the prebuilt image, can't pull it) */
  notice: string | null
  /** the image the owner rolled back from; not adopted again until the code changes */
  heldBack: string | null
}

export interface Failure {
  tag: string
  error: string
  at: number
  /** failures of this tag in a row */
  attempts?: number
}

/** when the registry first said it doesn't have a tag */
interface Unpublished {
  tag: string
  since: number
}

export interface ImageStore {
  get<T>(key: string): T | null
  set(key: string, value: unknown): void
}

export interface ImageDeps {
  docker(args: string[], opts: RunOptions): Promise<RunResult>
  /** download an image, saying how far it is; default: `docker pull`, which only counts layers */
  pull?(ref: string, opts: { timeoutMs: number; onProgress(p: PullProgress): void }): Promise<RunResult>
  /** computer/test.sh <tag>; quick = only the offline checks (a pulled image passed the full suite in CI) */
  runTest(tag: string, onData: (chunk: string) => void, opts: { quick: boolean }): Promise<RunResult>
  /** content hash (12 hex) of computer/** */
  hash(): string | Promise<string>
  /** published repository, e.g. "ghcr.io/someone/igor-computer" */
  imageRepo: string | (() => string)
  /** directory with the Dockerfile */
  imageDir: string
  /** build the image here when it can't be downloaded (default). The app doesn't: it tries again later. */
  canBuild?: boolean
  /** igor is quitting and may have taken docker away: what fails now says nothing about the image */
  stopping?(): boolean
  getCurrent(): string
  setCurrent(tag: string): void
  store: ImageStore
  onChange(): void
  log: { info(...a: unknown[]): void; warn(...a: unknown[]): void }
  now?(): number
  sleep?(ms: number): Promise<void>
}

const K_FAILED = 'computer.image.failed'
const K_PREVIOUS = 'computer.image.previousTag'
const K_HELD = 'computer.image.heldBack'
const K_UNPUBLISHED = 'computer.image.unpublished'

export type Plan = 'ready' | 'held' | 'wait' | 'adopt' | 'fetch'

/**
 * How long after a failure the tag is tried again: RETRY_FAILED_MS while a working image runs; with
 * none yet (fresh install) sooner, FIRST_RETRY_MS doubling per failure up to RETRY_FAILED_MS.
 */
export function retryDelay(failed: Failure, haveWorkingImage: boolean): number {
  if (haveWorkingImage) return RETRY_FAILED_MS
  return Math.min(RETRY_FAILED_MS, FIRST_RETRY_MS * 2 ** Math.max(0, (failed.attempts ?? 1) - 1))
}

/**
 * What to do about the image:
 * - ready: the desired image is the one in use;
 * - held: the owner rolled back from it (until the code changes);
 * - wait: it failed recently (retried after retryDelay(), when the code changes, or when forced);
 * - adopt: it is here already but not in use: test it, then adopt it;
 * - fetch: pull it (or build it), test it, adopt it.
 * Only an owner's request forces; the automatic paths (health tick, first start) never do.
 */
export function planImage(o: { desired: string; current: string; desiredPresent: boolean; currentPresent: boolean; held: string | null; failed: Failure | null; now: number; force?: boolean }): Plan {
  if (o.desired === o.current && o.desiredPresent) return 'ready'
  if (!o.force && o.held === o.desired && o.currentPresent) return 'held'
  if (!o.force && o.failed?.tag === o.desired && o.now - o.failed.at < retryDelay(o.failed, !!o.current && o.currentPresent)) return 'wait'
  return o.desiredPresent ? 'adopt' : 'fetch'
}

/**
 * Why `docker pull` failed:
 * - missing: the registry has no such tag (yet): the Action may still be building it;
 * - denied: anonymous access refused: the package is private, or the repository never published one;
 * - platform: published, but not for this machine's architecture;
 * - network: the registry couldn't be reached or the transfer broke (worth retrying);
 * - other: anything else.
 */
export type PullFailure = 'missing' | 'denied' | 'platform' | 'network' | 'other'
export function classifyPullError(r: RunResult): PullFailure {
  const t = `${r.stderr}\n${r.stdout}`.toLowerCase()
  if (/no matching manifest|does not match the specified platform/.test(t)) return 'platform'
  if (/manifest unknown|: not found|not found: manifest|name unknown/.test(t)) return 'missing'
  if (/\bdenied\b|unauthorized|authentication required|forbidden/.test(t)) return 'denied'
  if (
    r.timedOut ||
    /timeout|timed out|no such host|dial tcp|connection (reset|refused)|network is unreachable|unexpected eof|\beof\b|tls handshake|temporary failure|server misbehaving|i\/o timeout|\b50[0-4]\b|too many requests|toomanyrequests/.test(
      t,
    )
  )
    return 'network'
  return 'other'
}

/** Which local igor-computer tags to remove: all but the kept ones and those a container uses. */
export function tagsToPrune(tags: { ref: string; id: string }[], keep: string[], usedIds: string[]): string[] {
  const k = new Set(keep.filter(Boolean))
  const used = new Set(usedIds.map(normId))
  return tags.filter((t) => !k.has(t.ref) && !t.ref.endsWith(':<none>') && !used.has(normId(t.id))).map((t) => t.ref)
}
const normId = (id: string) => id.replace(/^sha256:/, '').slice(0, 12)

/** "step 5/14" from build output: BuildKit's "#7 [ 5/14] RUN …" or the legacy builder's "Step 5/14 : RUN …" */
export function buildProgress(chunk: string): string | null {
  const m = [...chunk.matchAll(/\[(?:[\w.-]+\s+)?\s*(\d+)\/(\d+)\]|^Step (\d+)\/(\d+) :/gm)].pop()
  return m ? `step ${m[1] ?? m[3]}/${m[2] ?? m[4]}` : null
}

/** "3/9 layers" from `docker pull` output (layers and done accumulate across chunks) */
export function pullProgress(chunk: string, layers: Set<string>, done: Set<string>): string | null {
  for (const m of chunk.matchAll(/^([0-9a-f]{12}): (.+)$/gm)) {
    layers.add(m[1])
    if (/^(Pull complete|Already exists)/.test(m[2].trim())) done.add(m[1])
  }
  return layers.size ? `${done.size}/${layers.size} layers` : null
}

/** what keeps the container from being recreated now (`restart`: igor from being restarted), or null when it may be */
export type BusyCheck = (restart: boolean) => string | null

/**
 * Whether a container update may happen now: recreate when the container is missing or stopped
 * (nothing to disturb), or when it is outdated and nothing is busy. Otherwise it waits ("update
 * ready") and the health tick tries again.
 */
export function rolloutDecision(o: { exists: boolean; running: boolean; outdated: boolean; busy: string | null }): 'create' | 'recreate' | 'start' | 'wait' | 'ok' {
  if (!o.exists) return 'create'
  if (!o.outdated) return o.running ? 'ok' : 'start'
  if (!o.running) return 'recreate'
  return o.busy ? 'wait' : 'recreate'
}

/** how many checks test.sh has reported so far (its closing table lists them all again) */
export function checksDone(out: string): number {
  return (out.split(/^igor computer image test:/m)[0].match(/^(?:ok {4}|FAIL {2}).*\n/gm) ?? []).length
}

/** test.sh's verdict in one line: its summary plus the first failed checks ("FAIL  <name>  <detail>" rows) */
export function testFailure(stdout: string, stderr = ''): string {
  const all = `${stdout}\n${stderr}`
  const failed = [...new Set([...all.matchAll(/^FAIL {2}(\S.*?)(?: {2,}|$)/gm)].map((m) => m[1].trim()))]
  const summary = stdout.match(/^FAIL: .*$/m)?.[0] ?? lastLine(all)
  return failed.length ? `${summary} (${failed.slice(0, 3).join(', ')}${failed.length > 3 ? ', …' : ''})` : summary
}

export function createImageManager(d: ImageDeps) {
  const now = () => d.now?.() ?? Date.now()
  const state: ImageState = { current: d.getCurrent(), desired: null, previous: false, phase: 'idle', progress: null, fraction: null, secondsLeft: null, error: null, notice: null, heldBack: null }
  let job: Promise<ImageState> | null = null
  const repo = () => (typeof d.imageRepo === 'function' ? d.imageRepo() : d.imageRepo)
  const sleep = (ms: number) => (d.sleep ? d.sleep(ms) : new Promise<void>((r) => setTimeout(r, ms)))

  const set = (patch: Partial<ImageState>) => {
    // these belong to one progress line
    Object.assign(state, 'progress' in patch ? { fraction: null, secondsLeft: null, ...patch } : patch)
    d.onChange()
  }

  /** shows a download's progress about once a second, and logs it every 25 % */
  function pullReporter() {
    let shownAt = 0
    let shown = ''
    let logged = 0
    const clock = pullClock()
    return (p: PullProgress) => {
      const text = pullText(p)
      if (text === shown || (now() - shownAt < PROGRESS_EVERY_MS && !p.unpacking)) return
      shownAt = now()
      shown = text
      const fraction = p.totalBytes && !p.unpacking ? Math.min(1, p.doneBytes / p.totalBytes) : null
      set({ progress: text, fraction, secondsLeft: clock(p, now()) })
      const quarter = Math.floor((fraction ?? 0) * 4)
      if (p.unpacking) d.log.info('downloaded the computer image; unpacking it')
      else if (quarter > logged) {
        logged = quarter
        d.log.info(`downloading the computer image: ${text}`)
      }
    }
  }

  async function present(ref: string): Promise<string | null> {
    if (!ref) return null
    const r = await d.docker(['image', 'inspect', '-f', '{{.Id}}', ref], { timeoutMs: 15_000 })
    return r.code === 0 ? r.stdout.trim() || null : null
  }

  /** pull the published image (retrying network errors) and give it the local tag; 'ok' or why not */
  async function pull(hash: string, tag: string): Promise<{ ok: true } | { ok: false; why: PullFailure; detail: string }> {
    const remote = remoteRef(repo(), hash)
    set({ phase: 'pulling', progress: null })
    for (let attempt = 1; ; attempt++) {
      d.log.info(`pulling ${remote}${attempt > 1 ? ` (attempt ${attempt})` : ''}`)
      const layers = new Set<string>()
      const done = new Set<string>()
      const r = d.pull
        ? await d.pull(remote, { timeoutMs: 60 * 60_000, onProgress: pullReporter() })
        : await d.docker(['pull', remote], {
            timeoutMs: 60 * 60_000,
            onData: (chunk) => {
              const p = pullProgress(chunk, layers, done)
              if (p) set({ progress: p })
            },
          })
      if (r.code === 0) break
      const why = classifyPullError(r)
      const detail = r.timedOut ? 'the download timed out' : lastLine(r.stderr || r.stdout)
      if (why === 'network' && attempt < PULL_ATTEMPTS && !d.stopping?.()) {
        d.log.info(`pulling ${remote} failed (${detail}); trying again`)
        set({ progress: 'Trying the download again' })
        await sleep(attempt * 20_000)
        continue
      }
      return { ok: false, why, detail }
    }
    const t = await d.docker(['tag', remote, tag], { timeoutMs: 30_000 })
    // the local tag is what igor uses; drop the registry name (the image stays)
    await d.docker(['rmi', remote], { timeoutMs: 30_000 })
    return t.code === 0 ? { ok: true } : { ok: false, why: 'other', detail: lastLine(t.stderr) }
  }

  /**
   * Get the desired image: pull it, else build it here. A tag the registry doesn't have yet is waited
   * for (PUBLISH_GRACE_MS from when it was first missing) unless forced.
   */
  async function fetchImage(hash: string, desired: string, force: boolean): Promise<'wait' | { error: string | null; pulled: boolean }> {
    const p = await pull(hash, desired)
    if (p.ok) {
      set({ notice: null })
      return { error: null, pulled: true }
    }
    if (d.canBuild === false) {
      d.log.warn(`couldn't download the computer image (${p.why}): ${p.detail}`)
      return { error: downloadFailure(p.why, p.detail), pulled: false }
    }
    const remote = remoteRef(repo(), hash)
    if (p.why === 'missing') {
      let u = d.store.get<Unpublished>(K_UNPUBLISHED)
      if (u?.tag !== desired) {
        u = { tag: desired, since: now() }
        d.store.set(K_UNPUBLISHED, u)
      }
      const left = PUBLISH_GRACE_MS - (now() - u.since)
      if (!force && left > 0) {
        d.log.info(`${remote} isn't published yet; waiting for it (building it here in ${Math.ceil(left / 60_000)} min if it doesn't come)`)
        set({
          notice: `The prebuilt image for this version isn’t published yet (it is built after each change); igor waits for it, and builds it on this Mac if it hasn’t come in ${formatMinutes(left)}.`,
        })
        return 'wait'
      }
      d.log.info(`${remote} wasn't published; building it here`)
      set({ notice: null })
    } else if (p.why === 'denied') {
      d.log.warn(`can't pull ${remote} (${p.detail}): the package is private or doesn't exist; building it here`)
      set({
        notice: `Can’t download the prebuilt image from ${repo()} (access denied: the package is private, or nothing is published there), so it is built on this Mac. Make the package public, or set computer.imageRepo in settings.json to where your images are published.`,
      })
    } else {
      d.log.info(`no prebuilt image (${p.why}: ${p.detail}); building it here`)
      set({ notice: null })
    }
    return { error: await build(hash, desired), pulled: false }
  }

  async function build(hash: string, tag: string): Promise<string | null> {
    set({ phase: 'building', progress: null })
    d.log.info(`building ${tag} from ${d.imageDir}`)
    // Low priority in the sense that matters: it runs in the background while the current
    // computer keeps working. (BuildKit runs inside the VM's dockerd, so the client can't renice it.)
    // no --progress flag: the legacy builder (Homebrew's docker without buildx) doesn't know it, and
    // BuildKit prints plain progress anyway when its output isn't a terminal
    // --force-rm: a failed step's container doesn't stay behind (legacy builder)
    const r = await d.docker(['build', '--force-rm', '--label', `igor.hash=${hash}`, '-t', tag, d.imageDir], {
      timeoutMs: 120 * 60_000,
      head: 2_000,
      tail: 8_000,
      onData: (chunk) => {
        const p = buildProgress(chunk)
        if (p) set({ progress: p })
      },
    })
    if (r.code === 0) return null
    d.log.warn(`building ${tag} failed: ${lastLine(r.stderr || r.stdout)}`)
    return 'It couldn’t be built on this Mac.'
  }

  async function test(tag: string, quick: boolean): Promise<string | null> {
    set({ phase: 'testing', progress: null })
    d.log.info(`testing ${tag}${quick ? ' (offline checks)' : ''}`)
    let out = ''
    const r = await d.runTest(
      tag,
      (chunk) => {
        out += chunk
        const n = checksDone(out)
        // the count only: the raw lines ("No virtual environment found" is one that passes) are for the log
        if (n) set({ progress: n === 1 ? '1 check done' : `${n} checks done` })
      },
      { quick },
    )
    if (r.code === 0) return null
    d.log.warn(`${tag} failed its tests: ${testFailure(r.stdout, r.stderr)}`)
    return 'The new one didn’t pass its check.'
  }

  async function prune(keep: string[]) {
    const ls = await d.docker(['image', 'ls', LOCAL_REPO, '--format', '{{.Repository}}:{{.Tag}} {{.ID}}'], { timeoutMs: 15_000 })
    if (ls.code !== 0) return
    const tags = ls.stdout
      .split('\n')
      .map((l) => l.trim().split(/\s+/))
      .filter((p) => p.length === 2)
      .map(([ref, id]) => ({ ref, id }))
    const ps = await d.docker(['ps', '-aq'], { timeoutMs: 15_000 })
    const ids = ps.stdout.split(/\s+/).filter(Boolean)
    let used: string[] = []
    if (ids.length) {
      const ins = await d.docker(['inspect', '-f', '{{.Image}}', ...ids], { timeoutMs: 15_000 })
      used = ins.stdout.split(/\s+/).filter(Boolean)
    }
    for (const ref of tagsToPrune(tags, keep, used)) {
      const r = await d.docker(['rmi', ref], { timeoutMs: 60_000 })
      if (r.code === 0) d.log.info(`removed old image ${ref}`)
    }
    // what builds leave behind in the VM: untagged layers (legacy builder) and old BuildKit cache.
    // Only after a success: after a failure they are what makes the retry fast.
    await d.docker(['image', 'prune', '-f'], { timeoutMs: 5 * 60_000 })
    await d.docker(['builder', 'prune', '-f', '--filter', 'until=168h'], { timeoutMs: 5 * 60_000 })
  }

  /** make `tag` the image in use; the one before becomes :previous */
  async function adopt(tag: string) {
    const prev = d.getCurrent()
    if (prev && prev !== tag && (await present(prev))) {
      await d.docker(['tag', prev, PREVIOUS_TAG], { timeoutMs: 30_000 })
      d.store.set(K_PREVIOUS, prev)
    }
    d.setCurrent(tag)
    d.store.set(K_FAILED, null)
    d.store.set(K_UNPUBLISHED, null)
    d.log.info(`the computer image is now ${tag}`)
    await prune([tag, PREVIOUS_TAG, d.store.get<string>(K_PREVIOUS) ?? ''])
  }

  async function check(force: boolean): Promise<ImageState> {
    const hash = await d.hash()
    const desired = localTag(hash)
    const current = d.getCurrent()
    const [desiredId, currentId, previousId] = await Promise.all([present(desired), present(current), present(PREVIOUS_TAG)])
    const held = d.store.get<string>(K_HELD)
    const failed = d.store.get<Failure>(K_FAILED)
    set({ desired, current, previous: !!previousId, heldBack: held === desired ? held : null, error: failed?.tag === desired ? failed.error : null })
    const plan = planImage({ desired, current, desiredPresent: !!desiredId, currentPresent: !!currentId, held, failed, now: now(), force })
    if (plan === 'ready' || plan === 'held' || plan === 'wait') return { ...state }

    let error: string | null = null
    // a pulled image passed the full suite in CI: here only the offline checks run (a proxy or a
    // blocked mirror must not throw away a good image). A local build gets the full suite.
    let pulled = false
    if (plan === 'fetch') {
      const got = await fetchImage(hash, desired, force)
      if (got === 'wait') return { ...state }
      ;({ error, pulled } = got)
    }
    if (!error) error = await test(desired, pulled)
    if (error && d.stopping?.()) return { ...state }
    if (error) {
      d.log.warn(`computer image ${desired}: ${error}`)
      // never keep an untested or failed image around under the tag igor would use
      if (desired !== d.getCurrent()) await d.docker(['rmi', desired], { timeoutMs: 60_000 })
      const attempts = failed?.tag === desired ? (failed.attempts ?? 1) + 1 : 1
      d.store.set(K_FAILED, { tag: desired, error, at: now(), attempts } satisfies Failure)
      set({ error })
      return { ...state }
    }
    if (held === desired) d.store.set(K_HELD, null)
    await adopt(desired)
    set({ current: desired, error: null, heldBack: null, previous: !!(await present(PREVIOUS_TAG)) })
    return { ...state }
  }

  return {
    state: (): ImageState => ({ ...state, current: d.getCurrent() }),
    busy: () => job != null,

    /**
     * Make sure the desired image is ready (pull/build, test, adopt). One at a time: a call during a
     * run gets that run. `force` retries a recent failure and ignores a rollback hold.
     */
    ensure(force = false): Promise<ImageState> {
      if (job) return job
      set({ phase: 'checking', progress: null })
      job = check(force)
        .catch((e) => {
          d.log.warn(`the computer image couldn't be checked: ${e instanceof Error ? e.message : String(e)}`)
          set({ error: LOG_SAYS_WHY })
          return { ...state }
        })
        .finally(() => {
          job = null
          set({ phase: 'idle', progress: null })
        })
      return job
    },

    /**
     * Switch to the previous image (and keep the one rolled back from as :previous, so a second
     * rollback goes forward again). The image rolled back from isn't adopted again by itself until
     * the code changes. Returns the image now in use.
     */
    async rollback(): Promise<string> {
      if (job) throw new Error('The computer image is being updated; try again when that is done.')
      const prevId = await present(PREVIOUS_TAG)
      if (!prevId) throw new Error('There is no previous computer image to go back to.')
      const cur = d.getCurrent()
      const prevTag = d.store.get<string>(K_PREVIOUS) || `${LOCAL_REPO}:rollback`
      // give the previous image its own name again (pruning may have taken it), then swap
      await d.docker(['tag', PREVIOUS_TAG, prevTag], { timeoutMs: 30_000 })
      // held even when its image is gone (pruned by hand), or the next check would fetch it again
      if (cur) d.store.set(K_HELD, cur)
      if (cur && (await present(cur))) {
        await d.docker(['tag', cur, PREVIOUS_TAG], { timeoutMs: 30_000 })
        d.store.set(K_PREVIOUS, cur)
      }
      d.setCurrent(prevTag)
      d.log.info(`rolled the computer image back to ${prevTag}${cur ? ` (from ${cur})` : ''}`)
      set({ current: prevTag, heldBack: cur || null, previous: true, error: null })
      return prevTag
    },
  }
}

export type ImageManager = ReturnType<typeof createImageManager>

/** why there's no image, where it can only be downloaded */
export function downloadFailure(why: PullFailure, detail: string): string {
  if (why === 'network') return 'It couldn’t be downloaded. Check this Mac’s internet connection.'
  if (why === 'missing') return 'It isn’t available for this version of igor yet.'
  if (/no space left on device/i.test(detail)) return 'There isn’t enough free space to download it.'
  return 'It couldn’t be downloaded.'
}

function formatMinutes(ms: number): string {
  const m = Math.max(1, Math.ceil(ms / 60_000))
  return m < 90 ? `${m} min` : `about ${Math.round(m / 60)} h`
}

function lastLine(s: string): string {
  const lines = s.trim().split('\n').filter(Boolean)
  return (lines[lines.length - 1] ?? 'unknown error').slice(0, 300)
}
