// The thinking part of a release: is there anything to do, are the notes there, is everything set up,
// and the signed update feed. The doing is in release-package.sh and release-publish.sh, and the order
// of it all in .github/workflows/release.yml. How to release: docs/releasing.md.
//
// Only modules that come with Bun: the release runs this without installing dependencies first.
import { execFileSync } from 'node:child_process'
import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')

/** A problem the person releasing can fix: shown as one plain line, no stack. */
export class ReleaseError extends Error {}

// ---------------------------------------------------------------------------------------------
// Versions and notes
// ---------------------------------------------------------------------------------------------

/** X.Y.Z as numbers; there are no pre-releases, so anything else is a mistake. */
export function parseVersion(version: string): [number, number, number] {
  const m = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version)
  if (!m) throw new ReleaseError(`The version in package.json must look like 1.2.3, not "${version}".`)
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

export function isNewer(version: string, than: string): boolean {
  const a = parseVersion(version)
  const b = parseVersion(than)
  const i = a.findIndex((n, j) => n !== b[j])
  return i !== -1 && a[i]! > b[i]!
}

/** The version's section of CHANGELOG.md: "## 1.2.3", anything after the number (a date) is fine. */
export function notesFor(changelog: string, version: string): string {
  const lines = changelog.split('\n')
  const start = lines.findIndex((l) => l.startsWith('## ') && l.slice(3).trim().split(/\s/)[0] === version)
  const missing = `CHANGELOG.md needs a "## ${version}" section that says what changed.`
  if (start === -1) throw new ReleaseError(missing)
  const length = lines.slice(start + 1).findIndex((l) => l.startsWith('## '))
  const notes = lines
    .slice(start + 1, length === -1 ? undefined : start + 1 + length)
    .join('\n')
    .trim()
  if (!notes) throw new ReleaseError(missing)
  return notes
}

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * The notes as the HTML the update window shows. Headings, bullets and paragraphs, with bold, code and
 * links reduced to their text: it never loads or links to anything.
 */
export function notesHtml(markdown: string): string {
  const inline = (s: string) =>
    escapeXml(
      s
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1'),
    )
  const blocks: { tag: 'h3' | 'li' | 'p'; text: string }[] = []
  let open = false // whether the next plain line continues the last block
  for (const line of markdown.split('\n').map((l) => l.trim())) {
    const heading = /^#+\s+(.*)$/.exec(line)
    const bullet = /^[-*]\s+(.*)$/.exec(line)
    if (heading) blocks.push({ tag: 'h3', text: heading[1]! })
    else if (bullet) blocks.push({ tag: 'li', text: bullet[1]! })
    else if (line && open) blocks.at(-1)!.text += ` ${line}`
    else if (line) blocks.push({ tag: 'p', text: line })
    open = !!line && !heading
  }
  return blocks
    .map((b) => `<${b.tag}>${inline(b.text)}</${b.tag}>`)
    .join('')
    .replace(/(?:<li>.*?<\/li>)+/g, '<ul>$&</ul>')
}

// ---------------------------------------------------------------------------------------------
// Is there a release to make?
// ---------------------------------------------------------------------------------------------

export interface ReleaseState {
  version: string
  changelog: string
  /** this version's GitHub release is public (a draft isn't) */
  released: boolean
  /** this version's tag exists */
  tagged: boolean
  /** installed apps can see this version in the update feed */
  inFeed: boolean
  /** the newest public release, if any */
  latest: string | null
}

/** Why a push doesn't ask for a release, or null when it does. Running the workflow by hand always does. */
export function pushWithoutRelease(event: string, version: string, versionBefore: string | null): string | null {
  if (event !== 'push') return null
  if (versionBefore === null) return "Can't tell what changed in this push. To release, run this workflow by hand."
  return versionBefore === version ? `The version is still ${version}.` : null
}

/**
 * none: nothing to do. build: make and publish this version. feed: the release is public but the last
 * run stopped before the update feed, so only finish that, with the files people already download.
 */
export interface Plan {
  action: 'none' | 'build' | 'feed'
  why: string
}

export function plan(s: ReleaseState): Plan {
  parseVersion(s.version)
  if (s.released && s.inFeed) return { action: 'none', why: `igor ${s.version} is already out.` }
  if (s.released) return { action: 'feed', why: `igor ${s.version} is out, but not in the update feed yet.` }
  if (s.latest && !isNewer(s.version, s.latest)) throw new ReleaseError(`igor ${s.latest} is already out, so the version must be higher than that, not ${s.version}.`)
  if (s.tagged) throw new ReleaseError(`The tag v${s.version} exists without a release. Delete the tag, or use another version.`)
  notesFor(s.changelog, s.version)
  return { action: 'build', why: `Releasing igor ${s.version}.` }
}

// ---------------------------------------------------------------------------------------------
// Is everything set up?
// ---------------------------------------------------------------------------------------------

export const SECRETS = [
  'APPLE_CERTIFICATE',
  'APPLE_CERTIFICATE_PASSWORD',
  'APPLE_SIGNING_IDENTITY',
  'APPLE_TEAM_ID',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
  'APPLE_API_KEY',
  'SPARKLE_PRIVATE_KEY',
] as const

/**
 * Whether to go on. With no secrets at all, releases simply aren't set up (a fork, or before the
 * one-time setup): a push then only says so. Someone who asked for a release, or a half-done setup,
 * gets an error.
 */
export function setupState(event: string, env: Record<string, string | undefined>, pages: boolean) {
  const missing: string[] = SECRETS.filter((name) => !env[name]?.trim())
  const none = missing.length === SECRETS.length
  if (!pages) missing.push('GitHub Pages on the "updates" branch')
  if (missing.length === 0) return { ready: true, message: 'Releases are set up.' }
  const message = `Nothing was released. Missing: ${missing.join(', ')}. See docs/releasing.md, "One-time setup".`
  if (none && event === 'push') return { ready: false, message: `Releases aren't set up yet. ${message}` }
  throw new ReleaseError(message)
}

// ---------------------------------------------------------------------------------------------
// The update feed (Sparkle's appcast)
// ---------------------------------------------------------------------------------------------

// Sparkle's keys are raw 32-byte Ed25519 keys in base64; node:crypto wants the standard wrapping around them.
const PRIVATE_DER = Buffer.from('302e020100300506032b657004220420', 'hex')
const PUBLIC_DER = Buffer.from('302a300506032b6570032100', 'hex')

export function updateKey(secret: string): { privateKey: KeyObject; publicKey: string } {
  const seed = Buffer.from(secret.trim(), 'base64')
  if (seed.length !== 32) throw new ReleaseError('SPARKLE_PRIVATE_KEY must be 32 bytes in base64 (openssl rand -base64 32).')
  const privateKey = createPrivateKey({ key: Buffer.concat([PRIVATE_DER, seed]), format: 'der', type: 'pkcs8' })
  const der = createPublicKey(privateKey).export({ format: 'der', type: 'spki' })
  return { privateKey, publicKey: der.subarray(PUBLIC_DER.length).toString('base64') }
}

const FEED_START = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
<channel>
<title>igor updates</title>
`
const FEED_END = `</channel>
</rss>
`

/** Signs a feed the way Sparkle's sign_update does: a trailing comment over the bytes before it. */
export function signFeed(body: string, key: KeyObject): string {
  const bytes = Buffer.from(body)
  const signature = sign(null, bytes, key).toString('base64')
  return `${body}<!-- sparkle-signatures:\nedSignature: ${signature}\nlength: ${bytes.length}\n-->\n`
}

/** The signed part of a feed. Throws when it wasn't signed with this key. */
export function verifiedFeed(feed: string, key: KeyObject): string {
  const m = /<!-- sparkle-signatures:\nedSignature: (\S+)\nlength: (\d+)\n-->\s*$/.exec(feed)
  const body = m && Buffer.from(feed).subarray(0, Number(m[2]))
  const ok = m && body!.equals(Buffer.from(feed.slice(0, m.index))) && verify(null, body!, createPublicKey(key), Buffer.from(m[1]!, 'base64'))
  if (!ok)
    throw new ReleaseError(
      "The published update feed isn't signed with SPARKLE_PRIVATE_KEY. Either the key changed, and installed apps " +
        "would refuse the update, or someone else edited the feed. Don't release until you know which.",
    )
  return body!.toString()
}

export interface FeedItem {
  version: string
  /** CFBundleVersion: what Sparkle compares */
  build: string
  minimumSystemVersion: string
  notes: string
  url: string
  length: number
  signature: string
  date: Date
}

/** How Sparkle orders builds: number by number. */
function isNewerBuild(build: string, than: string): boolean {
  const [a, b] = [build, than].map((v) => v.split('.').map(Number)) as [number[], number[]]
  if ([...a, ...b].some((n) => !Number.isInteger(n))) throw new ReleaseError(`CFBundleVersion must be numbers, not "${build}".`)
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  return false
}

const itemVersion = (item: string) => /<sparkle:shortVersionString>([^<]*)</.exec(item)?.[1]

export const feedHas = (feed: string, version: string) => (feed.match(/<item>[\s\S]*?<\/item>/g) ?? []).some((item) => itemVersion(item) === version)

/**
 * The signed feed with this item in it. Older items stay: a Mac too old for the newest version still
 * finds the last one it can run. `feed` is the published one, or null for the first release.
 */
export function addToFeed(feed: string | null, item: FeedItem, key: KeyObject): string {
  const items = (feed ? verifiedFeed(feed, key).match(/<item>[\s\S]*?<\/item>/g) : null) ?? []
  const others = items.filter((i) => itemVersion(i) !== item.version)
  for (const other of others) {
    const build = /<sparkle:version>([^<]*)</.exec(other)?.[1] ?? ''
    if (isNewer(item.version, itemVersion(other) ?? '') && !isNewerBuild(item.build, build))
      throw new ReleaseError(`Installed apps have build ${build}, so they would ignore build ${item.build}. Builds must go up.`)
  }
  const entry = `<item>
<title>igor ${escapeXml(item.version)}</title>
<pubDate>${item.date.toUTCString()}</pubDate>
<sparkle:version>${escapeXml(item.build)}</sparkle:version>
<sparkle:shortVersionString>${escapeXml(item.version)}</sparkle:shortVersionString>
<sparkle:minimumSystemVersion>${escapeXml(item.minimumSystemVersion)}</sparkle:minimumSystemVersion>
<sparkle:hardwareRequirements>arm64</sparkle:hardwareRequirements>
<description>${escapeXml(notesHtml(item.notes))}</description>
<enclosure url="${escapeXml(item.url)}" length="${item.length}" type="application/octet-stream" sparkle:edSignature="${item.signature}"/>
</item>`
  return signFeed(`${FEED_START}${[entry, ...others].join('\n')}\n${FEED_END}`, key)
}

/** What the app inside a DMG says about itself. */
function readDmg(dmg: string): Record<string, string> {
  const mount = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-dmg-'))
  execFileSync('hdiutil', ['attach', dmg, '-nobrowse', '-readonly', '-mountpoint', mount, '-quiet'], { stdio: 'inherit' })
  try {
    const plist = path.join(mount, 'igor.app/Contents/Info.plist')
    return JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }))
  } finally {
    execFileSync('hdiutil', ['detach', mount, '-force', '-quiet'], { stdio: 'inherit' })
    fs.rmdirSync(mount)
  }
}

export function checkApp(info: Record<string, string>, version: string, publicKey: string, feedUrl: string): void {
  if (info.CFBundleShortVersionString !== version) throw new ReleaseError(`The DMG has igor ${info.CFBundleShortVersionString}, not ${version}.`)
  if (!info.CFBundleVersion || !info.LSMinimumSystemVersion) throw new ReleaseError('The app in the DMG has no CFBundleVersion or LSMinimumSystemVersion.')
  // a release that can't update itself can't be fixed by another release
  if (info.SUPublicEDKey !== publicKey) throw new ReleaseError("The app in the DMG wouldn't accept updates signed with SPARKLE_PRIVATE_KEY.")
  if (info.SUFeedURL !== feedUrl) throw new ReleaseError(`The app in the DMG looks for updates at ${info.SUFeedURL}, not ${feedUrl}.`)
}

// ---------------------------------------------------------------------------------------------
// Commands (run by the workflows)
// ---------------------------------------------------------------------------------------------

const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8')
const currentVersion = () => JSON.parse(read('package.json')).version as string

function need(name: string): string {
  const value = process.env[name]
  if (!value) throw new ReleaseError(`${name} is not set.`)
  return value
}

/** GET from GitHub's API; null when it isn't there. Any other failure stops: "unknown" is not "no". */
async function github(route: string, accept = 'application/vnd.github+json'): Promise<string | null> {
  const res = await fetch(`https://api.github.com/repos/${need('GITHUB_REPOSITORY')}/${route}`, {
    headers: { accept, authorization: `Bearer ${need('GH_TOKEN')}`, 'user-agent': 'igor-release' },
  })
  if (res.status === 404) return null
  if (!res.ok) throw new ReleaseError(`GitHub answered ${res.status} for ${route}. Try again.`)
  return res.text()
}

const publishedFeed = () => github('contents/appcast.xml?ref=updates', 'application/vnd.github.raw+json')

/** package.json's version before this push; null when that can't be told. */
function versionBefore(): string | null {
  const before = process.env.BEFORE_SHA ?? ''
  if (!/^[0-9a-f]{40}$/.test(before) || /^0+$/.test(before)) return null
  try {
    return JSON.parse(execFileSync('git', ['show', `${before}:package.json`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).version
  } catch {
    return null // a force-push: the old commit is gone
  }
}

function output(values: Record<string, string>): void {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}\n`)
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, lines.join(''))
  else process.stdout.write(lines.join(''))
}

function say(message: string, level: 'notice' | 'warning' | 'error' = 'notice'): void {
  console.log(process.env.GITHUB_ACTIONS ? `::${level}::${message}` : message)
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${message}\n`)
}

const commands: Record<string, (args: string[]) => Promise<void>> = {
  /** For pull requests: could this be released? */
  async check() {
    const version = currentVersion()
    parseVersion(version)
    notesFor(read('CHANGELOG.md'), version)
    console.log(`The version (${version}) and its notes are fine.`)
  },

  async plan() {
    if (need('GITHUB_REF') !== 'refs/heads/main') throw new ReleaseError('Releases are made from main.')
    const version = currentVersion()
    const skip = pushWithoutRelease(need('GITHUB_EVENT_NAME'), version, versionBefore())
    if (skip) {
      say(skip)
      return output({ action: 'none', version })
    }
    const latest = await github('releases/latest')
    // The feed as apps see it, not the file on the branch: GitHub Pages may not have picked that up. Right
    // after a release this can be a few minutes old; finishing the feed once more does no harm.
    const feed = await fetch(need('UPDATE_FEED')).then((res) => (res.ok ? res.text() : ''))
    const decision = plan({
      version,
      changelog: read('CHANGELOG.md'),
      // by tag, GitHub only answers with public releases, never drafts
      released: (await github(`releases/tags/v${version}`)) !== null,
      tagged: (await github(`git/ref/tags/v${version}`)) !== null,
      inFeed: feedHas(feed, version),
      latest: latest && (JSON.parse(latest).tag_name as string).replace(/^v/, ''),
    })
    say(decision.why)
    output({ action: decision.action, version })
  },

  async setup() {
    const pages = await github('pages')
    const state = setupState(need('GITHUB_EVENT_NAME'), process.env, !!pages && JSON.parse(pages).source?.branch === 'updates')
    if (!state.ready) {
      say(state.message, 'warning')
      return output({ ready: 'false' })
    }
    const { privateKey, publicKey } = updateKey(need('SPARKLE_PRIVATE_KEY'))
    // before anything is built: a feed we can't add to means there's no point
    const feed = await publishedFeed()
    if (feed) verifiedFeed(feed, privateKey)
    output({ ready: 'true', 'update-key': publicKey })
  },

  async notes() {
    console.log(notesFor(read('CHANGELOG.md'), currentVersion()))
  },

  /** feed <dmg> <output>: the published feed plus this DMG, signed. */
  async feed([dmg, out]) {
    if (!dmg || !out) throw new ReleaseError('Usage: release.ts feed <dmg> <output file>')
    const version = currentVersion()
    const { privateKey, publicKey } = updateKey(need('SPARKLE_PRIVATE_KEY'))
    const info = readDmg(dmg)
    checkApp(info, version, publicKey, need('UPDATE_FEED'))
    const bytes = fs.readFileSync(dmg)
    const feed = addToFeed(
      // a feed on disk instead of the published one, to try this without GitHub
      process.env.PREVIOUS_FEED ? fs.readFileSync(process.env.PREVIOUS_FEED, 'utf8') : await publishedFeed(),
      {
        version,
        build: info.CFBundleVersion!,
        minimumSystemVersion: info.LSMinimumSystemVersion!,
        notes: notesFor(read('CHANGELOG.md'), version),
        url: `https://github.com/${need('GITHUB_REPOSITORY')}/releases/download/v${version}/${path.basename(dmg)}`,
        length: bytes.length,
        signature: sign(null, bytes, privateKey).toString('base64'),
        date: new Date(),
      },
      privateKey,
    )
    fs.writeFileSync(out, feed)
    console.log(`Signed the update feed with igor ${version} in it.`)
  },
}

if (import.meta.main) {
  const [name = '', ...args] = process.argv.slice(2)
  try {
    if (!commands[name]) throw new ReleaseError(`Usage: release.ts ${Object.keys(commands).join('|')}`)
    await commands[name](args)
  } catch (err) {
    if (!(err instanceof ReleaseError)) throw err
    say(err.message, 'error')
    process.exitCode = 1
  }
}
