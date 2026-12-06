import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import {
  addToFeed,
  checkApp,
  feedHas,
  isNewer,
  notesFor,
  notesHtml,
  plan,
  pushWithoutRelease,
  ReleaseError,
  SECRETS,
  setupState,
  updateKey,
  verifiedFeed,
  type FeedItem,
  type ReleaseState,
} from './release'

const CHANGELOG = '# Changelog\n\n## 0.2.0 (tomorrow)\n\n- New: `x` & <y>\n  goes on\n\n## 0.1.0\n\nFirst.\n\n## 0.0.9\n'

test('only a push that changes the version asks for a release', () => {
  assert.match(pushWithoutRelease('push', '0.1.0', '0.1.0')!, /still 0\.1\.0/)
  assert.match(pushWithoutRelease('push', '0.1.0', null)!, /by hand/)
  assert.equal(pushWithoutRelease('push', '0.2.0', '0.1.0'), null)
  assert.equal(pushWithoutRelease('workflow_dispatch', '0.1.0', null), null)
})

test('plan: builds what is new, finishes what is half done, refuses the rest', () => {
  const state: ReleaseState = { version: '0.2.0', changelog: CHANGELOG, released: false, tagged: false, inFeed: false, latest: '0.1.0' }
  assert.equal(plan(state).action, 'build')
  assert.equal(plan({ ...state, latest: null }).action, 'build')
  assert.equal(plan({ ...state, released: true, tagged: true, latest: '0.2.0' }).action, 'feed')
  assert.equal(plan({ ...state, released: true, tagged: true, inFeed: true, latest: '0.2.0' }).action, 'none')
  assert.throws(() => plan({ ...state, latest: '0.10.0' }), /must be higher/)
  assert.throws(() => plan({ ...state, tagged: true }), /tag v0\.2\.0 exists/)
  assert.throws(() => plan({ ...state, version: '0.3.0' }), /needs a "## 0\.3\.0" section/)
  assert.throws(() => plan({ ...state, version: '0.2.0-beta.1' }), /must look like/)
})

test('setup: a push before the one-time setup only says so; anything else is an error naming what is missing', () => {
  const all = Object.fromEntries(SECRETS.map((name) => [name, 'x']))
  assert.equal(setupState('push', all, true).ready, true)
  assert.equal(setupState('push', {}, false).ready, false)
  assert.throws(() => setupState('workflow_dispatch', {}, false), /APPLE_CERTIFICATE.*docs\/releasing\.md/)
  assert.throws(() => setupState('push', { ...all, APPLE_API_KEY: ' ' }, true), /Missing: APPLE_API_KEY\./)
  assert.throws(() => setupState('push', all, false), /GitHub Pages/)
})

test('versions compare as numbers', () => {
  assert.ok(isNewer('0.10.0', '0.9.9') && isNewer('1.0.0', '0.9.9') && !isNewer('0.1.0', '0.1.0') && !isNewer('0.1.9', '0.2.0'))
})

test("notes come from the version's own section, and reach the update window as plain HTML", () => {
  assert.equal(notesFor(CHANGELOG, '0.1.0'), 'First.')
  assert.throws(() => notesFor(CHANGELOG, '0.0.9'), ReleaseError) // empty
  assert.throws(() => notesFor(CHANGELOG, '0.1'), ReleaseError)
  assert.equal(notesHtml(notesFor(CHANGELOG, '0.2.0')), '<ul><li>New: x &amp; &lt;y&gt; goes on</li></ul>')
  assert.equal(notesHtml('# A\nb\nc\n\n- **d**\n- [e](https://e.com)\n\nf'), '<h3>A</h3><p>b c</p><ul><li>d</li><li>e</li></ul><p>f</p>')
})

const item = (version: string): FeedItem => ({
  version,
  build: version,
  minimumSystemVersion: '13.5',
  notes: '- <b> & "c"',
  url: `https://example.com/igor-${version}.dmg`,
  length: 5,
  signature: 'c2ln',
  date: new Date(0),
})

test('the feed keeps older versions, replaces the same one, and is signed', () => {
  const { privateKey } = updateKey(randomBytes(32).toString('base64'))
  let feed = addToFeed(null, item('0.1.0'), privateKey)
  feed = addToFeed(feed, item('0.2.0'), privateKey)
  feed = addToFeed(feed, item('0.2.0'), privateKey)
  assert.equal(feed.match(/<item>/g)!.length, 2)
  assert.ok(feed.indexOf('igor 0.2.0') < feed.indexOf('igor 0.1.0'))
  assert.ok(feedHas(feed, '0.1.0') && feedHas(feed, '0.2.0') && !feedHas(feed, '0.2'))
  assert.ok(verifiedFeed(feed, privateKey).endsWith('</rss>\n'))
  // installed apps only look at the build
  assert.ok(addToFeed(feed, { ...item('0.3.0'), build: '0.10' }, privateKey))
  assert.throws(() => addToFeed(feed, { ...item('0.3.0'), build: '0.2' }, privateKey), /Builds must go up/)
  assert.throws(() => addToFeed(feed, { ...item('0.3.0'), build: 'abc' }, privateKey), /must be numbers/)
  // never sign what someone else changed, nor with a key installed apps don't know
  assert.throws(() => addToFeed(feed.replace('0.1.0.dmg', '0.1.1.dmg'), item('0.3.0'), privateKey), /isn't signed/)
  assert.throws(() => addToFeed(`<x/>${feed}`, item('0.3.0'), privateKey), /isn't signed/)
  assert.throws(() => addToFeed(feed, item('0.3.0'), updateKey(randomBytes(32).toString('base64')).privateKey), /isn't signed/)
})

test("Sparkle's own tool accepts the signed feed", (t) => {
  const tool = path.resolve(import.meta.dirname, '../../.deps/sparkle/bin/sign_update')
  if (!fs.existsSync(tool)) return t.skip('Sparkle is not downloaded (scripts/app/build-app.sh does)')
  const secret = randomBytes(32).toString('base64')
  const dir = fs.mkdtempSync('/tmp/igor-feed-')
  t.after(() => fs.rmSync(dir, { recursive: true }))
  const file = path.join(dir, 'appcast.xml')
  fs.writeFileSync(file, addToFeed(null, item('0.1.0'), updateKey(secret).privateKey))
  // the key comes on stdin: without --ed-key-file this tool would ask the Keychain
  const r = spawnSync(tool, ['--verify', '--ed-key-file', '-', file], { input: secret, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
})

test('a key that is not 32 bytes is refused', () => {
  assert.throws(() => updateKey('bm90IGEga2V5'), /openssl rand -base64 32/)
})

test('the app in the DMG must be this version and able to update itself', () => {
  const info = { CFBundleShortVersionString: '0.1.0', CFBundleVersion: '1', LSMinimumSystemVersion: '13.5', SUPublicEDKey: 'k', SUFeedURL: 'https://f' }
  checkApp(info, '0.1.0', 'k', 'https://f')
  assert.throws(() => checkApp(info, '0.2.0', 'k', 'https://f'), /not 0\.2\.0/)
  assert.throws(() => checkApp(info, '0.1.0', 'other', 'https://f'), /wouldn't accept/)
  assert.throws(() => checkApp(info, '0.1.0', 'k', 'https://g'), /looks for updates/)
})
