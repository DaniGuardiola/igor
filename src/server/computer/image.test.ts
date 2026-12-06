import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RunOptions, RunResult } from './docker'
import {
  buildProgress,
  checksDone,
  classifyPullError,
  createImageManager,
  FIRST_RETRY_MS,
  type Failure,
  localTag,
  planImage,
  PREVIOUS_TAG,
  PUBLISH_GRACE_MS,
  pullProgress,
  remoteRef,
  RETRY_FAILED_MS,
  retryDelay,
  rolloutDecision,
  tagsToPrune,
  testFailure,
} from './image'

const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '', timedOut: false, aborted: false })
const fail = (stderr = 'nope'): RunResult => ({ code: 1, stdout: '', stderr, timedOut: false, aborted: false })

/** A pretend docker: images by ref → id, containers' image ids, and switches for pull/build/test. */
function fakeDocker(init: Record<string, string> = {}) {
  const images = new Map(Object.entries(init))
  const calls: string[][] = []
  const f = {
    images,
    calls,
    containers: [] as string[],
    pullOk: true,
    /** what a failing pull says (GHCR's answer for a private or missing package) */
    pullError: 'Error response from daemon: error from registry: denied',
    /** fail this many pulls first with pullError, then succeed */
    pullFailures: 0,
    buildOk: true,
    testOk: true,
    tested: [] as string[],
    quick: [] as boolean[],
    nextId: 100,
    async docker(args: string[], opts: RunOptions): Promise<RunResult> {
      calls.push(args)
      const [cmd, ...rest] = args
      if (cmd === 'image' && rest[0] === 'inspect') {
        const id = images.get(rest[rest.length - 1])
        return id ? ok(id) : fail('No such image')
      }
      if (cmd === 'image' && rest[0] === 'ls') {
        const repo = rest[1]
        return ok(
          [...images]
            .filter(([r]) => r.startsWith(`${repo}:`))
            .map(([r, id]) => `${r} ${id}`)
            .join('\n'),
        )
      }
      if (cmd === 'pull') {
        if (!f.pullOk) return fail(f.pullError)
        if (f.pullFailures > 0) {
          f.pullFailures--
          return fail(f.pullError)
        }
        opts.onData?.('aaaaaaaaaaaa: Pulling fs layer\nbbbbbbbbbbbb: Already exists\n', 'stdout')
        opts.onData?.('aaaaaaaaaaaa: Pull complete\n', 'stdout')
        images.set(rest[0], `sha256:pulled${f.nextId++}`)
        return ok()
      }
      if (cmd === 'tag') {
        const id = images.get(rest[0])
        if (!id) return fail('No such image')
        images.set(rest[1], id)
        return ok()
      }
      if (cmd === 'rmi') {
        const id = images.get(rest[0])
        if (!id) return fail('No such image')
        images.delete(rest[0])
        return ok()
      }
      if (cmd === 'build') {
        opts.onData?.('#5 [ 2/12] RUN apt-get update\n', 'stderr')
        if (!f.buildOk) return fail('ERROR: failed to solve')
        images.set(rest[rest.indexOf('-t') + 1], `sha256:built${f.nextId++}`)
        return ok()
      }
      if (cmd === 'image' && rest[0] === 'prune') return ok()
      if (cmd === 'builder' && rest[0] === 'prune') return ok()
      if (cmd === 'ps') return ok(f.containers.map((_, i) => `c${i}`).join('\n'))
      if (cmd === 'inspect') return ok(f.containers.join('\n'))
      return fail(`unexpected ${args.join(' ')}`)
    },
    async runTest(tag: string, onData: (c: string) => void, opts: { quick: boolean }): Promise<RunResult> {
      f.tested.push(tag)
      f.quick.push(opts.quick)
      onData('ok: chrome answers\n')
      return f.testOk ? ok('all good') : fail('FAIL: claude --version is not the pin')
    },
  }
  return f
}

function manager(f: ReturnType<typeof fakeDocker>, o: { hash?: string; current?: string; now?: () => number; canBuild?: boolean; stopping?: () => boolean } = {}) {
  const kv = new Map<string, unknown>()
  const st = { current: o.current ?? '', hash: o.hash ?? 'aaaaaaaaaaaa', changes: 0 }
  const m = createImageManager({
    docker: (a, opts) => f.docker(a, opts),
    runTest: (t, cb, opts) => f.runTest(t, cb, opts),
    hash: () => st.hash,
    imageRepo: 'ghcr.io/someone/igor-computer',
    imageDir: '/repo/computer',
    getCurrent: () => st.current,
    setCurrent: (t) => {
      st.current = t
    },
    store: { get: <T>(k: string) => (kv.get(k) as T) ?? null, set: (k, v) => void kv.set(k, v) },
    onChange: () => void st.changes++,
    log: { info() {}, warn() {} },
    now: o.now,
    canBuild: o.canBuild,
    stopping: o.stopping,
    sleep: async () => {},
  })
  return { m, st, kv }
}

const did = (f: ReturnType<typeof fakeDocker>, cmd: string) => f.calls.some((c) => c[0] === cmd)

test('tags: local by content hash, remote on GHCR', () => {
  assert.equal(localTag('0123456789ab'), 'igor-computer:0123456789ab')
  assert.equal(remoteRef('ghcr.io/someone/igor-computer', '0123456789ab'), 'ghcr.io/someone/igor-computer:0123456789ab')
  assert.equal(PREVIOUS_TAG, 'igor-computer:previous')
})

test('planImage decisions', () => {
  const base = { desired: 'igor-computer:b', current: 'igor-computer:a', desiredPresent: false, currentPresent: true, held: null, failed: null, now: 1_000_000 }
  assert.equal(planImage({ ...base, current: 'igor-computer:b', desiredPresent: true }), 'ready')
  assert.equal(planImage(base), 'fetch')
  assert.equal(planImage({ ...base, desiredPresent: true }), 'adopt')
  // the owner rolled back from it: hold, unless forced; a missing current image can't hold
  assert.equal(planImage({ ...base, desiredPresent: true, held: 'igor-computer:b' }), 'held')
  assert.equal(planImage({ ...base, desiredPresent: true, held: 'igor-computer:b', force: true }), 'adopt')
  assert.equal(planImage({ ...base, held: 'igor-computer:b', currentPresent: false }), 'fetch')
  // a recent failure waits; an old one, another hash or force retries
  const failed: Failure = { tag: 'igor-computer:b', error: 'x', at: base.now - 1000 }
  assert.equal(planImage({ ...base, failed }), 'wait')
  assert.equal(planImage({ ...base, failed, force: true }), 'fetch')
  assert.equal(planImage({ ...base, failed: { ...failed, at: base.now - RETRY_FAILED_MS - 1 } }), 'fetch')
  assert.equal(planImage({ ...base, failed: { ...failed, tag: 'igor-computer:c' } }), 'fetch')
  // fresh install: nothing in use yet
  assert.equal(planImage({ ...base, current: '', currentPresent: false }), 'fetch')
  // … and its failures are retried sooner, but still not on every tick
  const fresh = { ...base, current: '', currentPresent: false }
  assert.equal(planImage({ ...fresh, failed }), 'wait')
  assert.equal(planImage({ ...fresh, failed: { ...failed, at: base.now - FIRST_RETRY_MS - 1 } }), 'fetch')
  assert.equal(planImage({ ...fresh, failed: { ...failed, attempts: 2, at: base.now - FIRST_RETRY_MS - 1 } }), 'wait')
})

test('retryDelay: 6 h with a working image; from 10 min doubling up to 6 h without one', () => {
  const f = (attempts: number): Failure => ({ tag: 't', error: 'x', at: 0, attempts })
  assert.equal(retryDelay(f(1), true), RETRY_FAILED_MS)
  assert.equal(retryDelay(f(1), false), FIRST_RETRY_MS)
  assert.equal(retryDelay(f(3), false), 4 * FIRST_RETRY_MS)
  assert.equal(retryDelay(f(30), false), RETRY_FAILED_MS)
  assert.equal(retryDelay({ tag: 't', error: 'x', at: 0 }, false), FIRST_RETRY_MS)
})

test('classifyPullError: what docker pull says', () => {
  const r = (stderr: string, timedOut = false): RunResult => ({ code: 1, stdout: '', stderr, timedOut, aborted: false })
  assert.equal(classifyPullError(r('Error response from daemon: failed to resolve reference "ghcr.io/a/b:x": ghcr.io/a/b:x: not found')), 'missing')
  assert.equal(classifyPullError(r('manifest unknown: manifest unknown')), 'missing')
  assert.equal(classifyPullError(r('Error response from daemon: error from registry: denied\ndenied')), 'denied')
  assert.equal(classifyPullError(r('unauthorized: authentication required')), 'denied')
  assert.equal(classifyPullError(r('no matching manifest for linux/arm64/v8 in the manifest list entries')), 'platform')
  assert.equal(classifyPullError(r('failed to do request: Head "https://ghcr.io/v2/a/b/manifests/x": dial tcp: lookup ghcr.io: no such host')), 'network')
  assert.equal(classifyPullError(r('read tcp 1.2.3.4:5->6.7.8.9:443: read: connection reset by peer')), 'network')
  assert.equal(classifyPullError(r('', true)), 'network')
  assert.equal(classifyPullError(r('something odd')), 'other')
})

test('progress lines', () => {
  assert.equal(buildProgress('#12 [ 5/14] RUN npm i -g x'), 'step 5/14')
  assert.equal(buildProgress('#12 DONE 0.3s'), null)
  assert.equal(buildProgress('Step 3/9 : RUN apt-get update\n ---> Running in 1a2b\nStep 4/9 : COPY x /'), 'step 4/9')
  // BuildKit stage prefixes ("[stage-1 5/14]") count too
  assert.equal(buildProgress('#9 [stage-1  5/14] RUN x'), 'step 5/14')
  const layers = new Set<string>()
  const done = new Set<string>()
  assert.equal(pullProgress('abcdefabcdef: Pulling fs layer\n0123456789ab: Waiting\n', layers, done), '0/2 layers')
  assert.equal(pullProgress('abcdefabcdef: Pull complete\n0123456789ab: Already exists\n', layers, done), '2/2 layers')
  assert.equal(pullProgress('Digest: sha256:x', new Set(), new Set()), null)
})

test('checksDone counts finished checks, not the closing table', () => {
  assert.equal(checksDone('testing igor-computer:x in igor-test-y\n'), 0)
  assert.equal(checksDone('testing x\nok    boot   fine\nok    env: uv not on /lsiopy  error: No virtual environment found\nok    ha'), 2)
  assert.equal(checksDone('ok    a  x\nFAIL  b  y\n\nigor computer image test: x (3s)\nok    a  x\nFAIL  b  y\n'), 2)
})

test('testFailure: the summary and the failed checks', () => {
  const out = 'ok    chrome cdp                   fine\nFAIL  claude pin                   exit 1: 2.1.300\nFAIL  soffice pdf                  exit 1\nFAIL: 2 of 50 checks failed'
  assert.equal(testFailure(out), 'FAIL: 2 of 50 checks failed (claude pin, soffice pdf)')
  assert.equal(testFailure('', 'no image igor-computer:x'), 'no image igor-computer:x')
})

test('tagsToPrune keeps the current, previous and in-use images', () => {
  const tags = [
    { ref: 'igor-computer:new', id: 'sha256:111111111111aa' },
    { ref: 'igor-computer:previous', id: 'sha256:222222222222' },
    { ref: 'igor-computer:old', id: 'sha256:222222222222' },
    { ref: 'igor-computer:older', id: 'sha256:333333333333' },
    { ref: 'igor-computer:latest', id: 'sha256:444444444444' },
    { ref: 'igor-computer:<none>', id: 'sha256:555555555555' },
  ]
  assert.deepEqual(tagsToPrune(tags, ['igor-computer:new', 'igor-computer:previous', 'igor-computer:old'], ['sha256:444444444444']), ['igor-computer:older'])
})

test('fresh install: pulls the prebuilt image, tests it, adopts it (no build)', async () => {
  const f = fakeDocker()
  const { m, st } = manager(f)
  const s = await m.ensure()
  assert.equal(st.current, 'igor-computer:aaaaaaaaaaaa')
  assert.equal(s.current, 'igor-computer:aaaaaaaaaaaa')
  assert.equal(s.error, null)
  assert.ok(f.calls.some((c) => c[0] === 'pull' && c[1] === 'ghcr.io/someone/igor-computer:aaaaaaaaaaaa'))
  assert.ok(!did(f, 'build'))
  assert.deepEqual(f.tested, ['igor-computer:aaaaaaaaaaaa'])
  // CI ran the full suite on a published image: here only the offline checks
  assert.deepEqual(f.quick, [true])
  // the registry name is dropped, the local tag stays
  assert.ok(f.images.has('igor-computer:aaaaaaaaaaaa'))
  assert.ok(!f.images.has('ghcr.io/someone/igor-computer:aaaaaaaaaaaa'))
  assert.equal(m.state().phase, 'idle')
  // nothing before it: no :previous
  assert.ok(!f.images.has(PREVIOUS_TAG))
})

test('no prebuilt image: builds here, then tests and adopts; the old one becomes :previous; others are pruned', async () => {
  const f = fakeDocker({ 'igor-computer:old': 'sha256:old000000000', 'igor-computer:older': 'sha256:older0000000', 'igor-computer:latest': 'sha256:live00000000' })
  f.containers = ['sha256:live00000000'] // the live container still runs :latest
  f.pullOk = false
  const { m, st, kv } = manager(f, { current: 'igor-computer:old', hash: 'bbbbbbbbbbbb' })
  await m.ensure()
  assert.ok(did(f, 'pull'))
  const build = f.calls.find((c) => c[0] === 'build')!
  assert.deepEqual(build.slice(-3), ['-t', 'igor-computer:bbbbbbbbbbbb', '/repo/computer'])
  assert.ok(build.includes('igor.hash=bbbbbbbbbbbb'))
  assert.equal(st.current, 'igor-computer:bbbbbbbbbbbb')
  assert.equal(f.images.get(PREVIOUS_TAG), 'sha256:old000000000')
  assert.equal(kv.get('computer.image.previousTag'), 'igor-computer:old')
  // pruned: :older; kept: current, :previous, the previous' own tag, the image a container uses
  assert.ok(!f.images.has('igor-computer:older'))
  assert.ok(f.images.has('igor-computer:old'))
  assert.ok(f.images.has('igor-computer:latest'))
  assert.ok(m.state().previous)
  // a local build gets the full suite, and leaves no build leftovers behind
  assert.deepEqual(f.quick, [false])
  assert.ok(build.includes('--force-rm'))
  assert.ok(f.calls.some((c) => c[0] === 'image' && c[1] === 'prune'))
  // denied (private or missing package) is said, not only logged
  assert.match(m.state().notice ?? '', /Can't download the prebuilt image from ghcr\.io\/someone\/igor-computer/)
})

test("a tag the registry doesn't have yet is waited for (no build), then built after the grace period", async () => {
  let now = 5_000_000
  const f = fakeDocker({ 'igor-computer:old': 'sha256:old000000000' })
  f.pullOk = false
  f.pullError = 'failed to resolve reference "ghcr.io/someone/igor-computer:bbbbbbbbbbbb": not found'
  const { m, st } = manager(f, { current: 'igor-computer:old', hash: 'bbbbbbbbbbbb', now: () => now })
  let s = await m.ensure()
  assert.ok(!did(f, 'build'))
  assert.equal(f.tested.length, 0)
  assert.equal(s.error, null)
  assert.match(s.notice ?? '', /isn't published yet/)
  // later ticks look again (a cheap manifest check) and keep waiting; the clock runs from the first miss
  now += PUBLISH_GRACE_MS / 2
  s = await m.ensure()
  assert.ok(!did(f, 'build'))
  // published meanwhile: pulled, not built
  f.pullOk = true
  await m.ensure()
  assert.equal(st.current, 'igor-computer:bbbbbbbbbbbb')
  assert.ok(!did(f, 'build'))
  assert.equal(m.state().notice, null)

  // never published: built here once the grace period is over
  const g = fakeDocker({ 'igor-computer:old': 'sha256:old000000000' })
  g.pullOk = false
  g.pullError = f.pullError
  const two = manager(g, { current: 'igor-computer:old', hash: 'cccccccccccc', now: () => now })
  await two.m.ensure()
  assert.ok(!did(g, 'build'))
  now += PUBLISH_GRACE_MS + 1
  await two.m.ensure()
  assert.ok(did(g, 'build'))
  assert.equal(two.st.current, 'igor-computer:cccccccccccc')
})

test('the owner can skip the wait for an unpublished tag', async () => {
  const f = fakeDocker()
  f.pullOk = false
  f.pullError = 'manifest unknown'
  const { m, st } = manager(f)
  await m.ensure(true)
  assert.ok(did(f, 'build'))
  assert.equal(st.current, 'igor-computer:aaaaaaaaaaaa')
})

test('a network error is retried (resuming the pull) before anything is built', async () => {
  const f = fakeDocker()
  f.pullFailures = 2
  f.pullError = 'read tcp 10.0.0.2:5->1.2.3.4:443: read: connection reset by peer'
  const { m, st } = manager(f)
  await m.ensure()
  assert.equal(f.calls.filter((c) => c[0] === 'pull').length, 3)
  assert.ok(!did(f, 'build'))
  assert.equal(st.current, 'igor-computer:aaaaaaaaaaaa')

  // unreachable for good: built here after the attempts
  const g = fakeDocker()
  g.pullOk = false
  g.pullError = 'dial tcp: lookup ghcr.io: no such host'
  await manager(g).m.ensure()
  assert.equal(g.calls.filter((c) => c[0] === 'pull').length, 3)
  assert.ok(did(g, 'build'))
})

test('the app never builds an image: it says why there is none and tries again later', async () => {
  for (const [error, says] of [
    ['dial tcp: lookup ghcr.io: no such host', /Check this Mac's internet connection; igor tries again by itself/],
    ['manifest unknown', /isn't available to download yet/],
  ] as const) {
    const f = fakeDocker()
    f.pullOk = false
    f.pullError = error
    const { m, st } = manager(f, { canBuild: false })
    await m.ensure()
    assert.ok(!did(f, 'build'))
    assert.equal(st.current, '')
    assert.match(m.state().error!, says)
  }
})

test("stopping igor in the middle of a download doesn't count against the image", async () => {
  const f = fakeDocker()
  f.pullOk = false
  f.pullError = 'connection reset by peer'
  const { m } = manager(f, { canBuild: false, stopping: () => true })
  await m.ensure()
  assert.equal(f.calls.filter((c) => c[0] === 'pull').length, 1)
  assert.equal(m.state().error, null)
})

test('fresh install: a failed image is not fetched again on every tick, only after its back-off', async () => {
  let now = 9_000_000
  const f = fakeDocker()
  f.testOk = false
  const { m, st } = manager(f, { now: () => now })
  await m.ensure()
  assert.equal(f.calls.filter((c) => c[0] === 'pull').length, 1)
  // the health tick a minute later: nothing heavy
  now += 60_000
  const s = await m.ensure()
  assert.equal(f.calls.filter((c) => c[0] === 'pull').length, 1)
  assert.match(s.error ?? '', /failed its tests/)
  // after the first back-off it tries again; the next back-off is twice as long
  now += FIRST_RETRY_MS
  await m.ensure()
  assert.equal(f.calls.filter((c) => c[0] === 'pull').length, 2)
  now += FIRST_RETRY_MS + 1
  await m.ensure()
  assert.equal(f.calls.filter((c) => c[0] === 'pull').length, 2)
  // the owner's retry goes now
  f.testOk = true
  await m.ensure(true)
  assert.equal(st.current, 'igor-computer:aaaaaaaaaaaa')
})

test('a failing test: the new image is removed, the current one stays, the error shows, no retry loop', async () => {
  let now = 1_000_000
  const f = fakeDocker({ 'igor-computer:old': 'sha256:old000000000' })
  f.testOk = false
  const { m, st } = manager(f, { current: 'igor-computer:old', hash: 'cccccccccccc', now: () => now })
  const s = await m.ensure()
  assert.equal(st.current, 'igor-computer:old')
  assert.ok(!f.images.has('igor-computer:cccccccccccc'))
  assert.match(s.error ?? '', /failed its tests: FAIL: claude --version/)
  // the next health tick doesn't pull/test again …
  f.calls.length = 0
  f.tested.length = 0
  const again = await m.ensure()
  assert.ok(!did(f, 'pull'))
  assert.equal(f.tested.length, 0)
  assert.match(again.error ?? '', /failed its tests/)
  // … until forced, or later
  f.testOk = true
  now += RETRY_FAILED_MS + 1
  await m.ensure()
  assert.equal(st.current, 'igor-computer:cccccccccccc')
  assert.equal(m.state().error, null)
})

test('a failing build keeps the current image and says why', async () => {
  const f = fakeDocker({ 'igor-computer:old': 'sha256:old000000000' })
  f.pullOk = false
  f.buildOk = false
  const { m, st } = manager(f, { current: 'igor-computer:old', hash: 'dddddddddddd' })
  const s = await m.ensure()
  assert.equal(st.current, 'igor-computer:old')
  assert.match(s.error ?? '', /building the image failed: ERROR: failed to solve/)
  assert.equal(f.tested.length, 0)
})

test('up to date: only looks, never pulls, builds or tests', async () => {
  const f = fakeDocker({ 'igor-computer:aaaaaaaaaaaa': 'sha256:cur000000000' })
  const { m } = manager(f, { current: 'igor-computer:aaaaaaaaaaaa' })
  await m.ensure()
  assert.ok(f.calls.every((c) => c[0] === 'image' && c[1] === 'inspect'))
  assert.equal(f.tested.length, 0)
})

test('an image already here but not in use is tested before it is adopted', async () => {
  const f = fakeDocker({ 'igor-computer:old': 'sha256:old000000000', 'igor-computer:eeeeeeeeeeee': 'sha256:new000000000' })
  const { m, st } = manager(f, { current: 'igor-computer:old', hash: 'eeeeeeeeeeee' })
  await m.ensure()
  assert.deepEqual(f.tested, ['igor-computer:eeeeeeeeeeee'])
  assert.ok(!did(f, 'pull') && !did(f, 'build'))
  assert.equal(st.current, 'igor-computer:eeeeeeeeeeee')
})

test('one run at a time', async () => {
  const f = fakeDocker()
  const { m } = manager(f)
  const [a, b] = [m.ensure(), m.ensure()]
  assert.equal(a, b)
  assert.ok(m.busy())
  await a
  assert.ok(!m.busy())
})

test('rollback swaps to the previous image and holds the newer one back until the code changes', async () => {
  const f = fakeDocker({ 'igor-computer:old': 'sha256:old000000000' })
  const { m, st, kv } = manager(f, { current: 'igor-computer:old', hash: 'ffffffffffff' })
  await m.ensure()
  assert.equal(st.current, 'igor-computer:ffffffffffff')

  const back = await m.rollback()
  assert.equal(back, 'igor-computer:old')
  assert.equal(st.current, 'igor-computer:old')
  // a second rollback would go forward again
  assert.equal(f.images.get(PREVIOUS_TAG), f.images.get('igor-computer:ffffffffffff'))
  assert.equal(kv.get('computer.image.heldBack'), 'igor-computer:ffffffffffff')

  // same code: the image rolled back from is not adopted again
  f.calls.length = 0
  f.tested.length = 0
  const s = await m.ensure()
  assert.equal(st.current, 'igor-computer:old')
  assert.equal(s.heldBack, 'igor-computer:ffffffffffff')
  assert.equal(f.tested.length, 0)

  // new code: a new image rolls out as usual
  st.hash = '111111111111'
  await m.ensure()
  assert.equal(st.current, 'igor-computer:111111111111')
  assert.equal(m.state().heldBack, null)
})

test('rollback holds the image rolled back from even when that image is gone', async () => {
  const f = fakeDocker({ 'igor-computer:old': 'sha256:old000000000' })
  const { m, st, kv } = manager(f, { current: 'igor-computer:old', hash: 'ffffffffffff' })
  await m.ensure()
  // pruned by hand
  f.images.delete('igor-computer:ffffffffffff')
  await m.rollback()
  assert.equal(st.current, 'igor-computer:old')
  assert.equal(kv.get('computer.image.heldBack'), 'igor-computer:ffffffffffff')
  f.calls.length = 0
  await m.ensure()
  assert.ok(!did(f, 'pull') && !did(f, 'build'), 'the rollback is not undone')
  assert.equal(st.current, 'igor-computer:old')
})

test('rollback: refused without a previous image', async () => {
  const f = fakeDocker({ 'igor-computer:aaaaaaaaaaaa': 'sha256:cur000000000' })
  const { m, st } = manager(f, { current: 'igor-computer:aaaaaaaaaaaa' })
  await assert.rejects(m.rollback(), /no previous computer image/)
  assert.equal(st.current, 'igor-computer:aaaaaaaaaaaa')
})

test('rolloutDecision: recreate only when idle (or when nothing runs)', () => {
  assert.equal(rolloutDecision({ exists: false, running: false, outdated: false, busy: 'x' }), 'create')
  assert.equal(rolloutDecision({ exists: true, running: true, outdated: false, busy: null }), 'ok')
  assert.equal(rolloutDecision({ exists: true, running: false, outdated: false, busy: 'x' }), 'start')
  assert.equal(rolloutDecision({ exists: true, running: true, outdated: true, busy: null }), 'recreate')
  assert.equal(rolloutDecision({ exists: true, running: true, outdated: true, busy: 'an assistant is working' }), 'wait')
  // a stopped container has nothing to disturb
  assert.equal(rolloutDecision({ exists: true, running: false, outdated: true, busy: 'a takeover is open' }), 'recreate')
})
