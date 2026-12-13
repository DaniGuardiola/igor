// Plugins, for whoever writes, reviews or publishes one. What is in plugins/ is ours; registry/<id>.json names the one
// approved version of somebody else's. A merged change of either is the approval, and `publish` brings it to every igor.
//
//   bun plugins new <id> server|code            a folder in plugins/ to start from
//   bun plugins check [<id>…]                   the rules, for folders in plugins/
//   bun plugins try                             an igor of its own with plugins/ in it: no account, no computer, nothing of yours
//   bun plugins probe <id>                      what a plugin's server says before anybody signed in
//   bun plugins entry <owner/repo>@<commit>[:folder]   check one on GitHub and write its registry/<id>.json
//   bun plugins review <base> <head>            what a pull request changes, as Markdown (plugins-check.yml)
//   bun plugins publish <folder>                bring a checkout of the branch `plugins` up to date (plugins-publish.yml)
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { type Manifest, more, PLUGIN_ID, RESERVED_IDS } from '../src/shared/plugin'
import type { IndexEntry, PluginIndex } from '../src/server/plugins/catalogue'
import { entryOf, officialPacks, openPack, type Pack, PACK_NAME, packFile, packFolder, parseManifest, REPO, treeUrl } from '../src/server/plugins/pack'
import { isNewer } from './app/release'
import { type Named, problems, ROOT, starts, taken, tempDir, tests } from './plugin-check'

/** registry/<id>.json: the one approved version of somebody else's plugin */
const Approved = z.strictObject({
  repo: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.)[\w.-]{1,100}$/),
  /** the plugin's folder in it; empty: all of it */
  path: z.union([z.literal(''), z.string().regex(PACK_NAME)]),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .max(20),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})
type Approved = z.infer<typeof Approved>
const Pulled = z.record(z.string().regex(PLUGIN_ID), z.string().trim().min(1).max(200))

/** where plugins of others are; tests have a GitHub of their own */
export const github = { git: 'https://github.com', api: 'https://api.github.com' }

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64_000_000 }).trim()
/** a file at a commit; null: it isn't there */
function show(root: string, rev: string, file: string): string | null {
  try {
    return execFileSync('git', ['show', `${rev}:${file}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64_000_000 })
  } catch {
    return null
  }
}
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'))
const inOneLine = (e: unknown) => (e instanceof z.ZodError ? e.issues.map((i) => [i.path.join('.'), i.message].filter(Boolean).join(': ')).join('; ') : (e as Error).message)

// ---------------------------------------------------------------------------------------------
// Somebody else's, from GitHub
// ---------------------------------------------------------------------------------------------

async function ask(route: string) {
  const token = process.env.GH_TOKEN
  const res = await fetch(`${github.api}/repos/${route}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${route}.`)
  return (await res.json()) as any
}

type Where = Pick<Approved, 'repo' | 'commit' | 'path'>

/** GitHub also serves commits of forks by the address of the original: whoever wrote it has to have it on their own branch. */
async function isTheirs({ repo, commit }: Where) {
  const is = await ask(repo)
  if (is.full_name !== repo) throw new Error(`${repo} is ${is.full_name} now.`)
  const { status } = await ask(`${repo}/compare/${encodeURIComponent(is.default_branch)}...${commit}`)
  if (status !== 'identical' && status !== 'behind') throw new Error(`${commit.slice(0, 12)} isn't on ${is.default_branch} of ${repo}.`)
}

/** The plugin's folder at exactly that commit. Nothing in it runs, and git's settings on this machine have no say. */
function fetchPlugin({ repo, commit, path: folder }: Where): string {
  const dir = tempDir()
  const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' }
  const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 }).trim()
  run('init', '-q')
  // .gitattributes can have git write something else than what one reads on GitHub
  fs.writeFileSync(path.join(dir, '.git/info/attributes'), '* -text -ident -filter !eol !working-tree-encoding\n')
  run('fetch', '-q', '--depth', '1', `${github.git}/${repo}`, commit)
  run('checkout', '-q', 'FETCH_HEAD')
  if (run('rev-parse', 'HEAD') !== commit) throw new Error(`GitHub sent another commit than ${commit}.`)
  const plugin = path.join(dir, folder)
  if (!fs.existsSync(plugin) || fs.realpathSync(plugin) !== plugin) throw new Error(`${repo} has no folder ${folder}.`)
  return plugin
}

/** every rule for somebody else's plugin, the ones that run it last */
async function wrongWith(dir: string): Promise<string[]> {
  const text = problems(dir, true)
  return text.length ? text : [...(await starts(packFolder(dir))), ...tests(dir)]
}

/** a folder in plugins/ that is a repository of its own is somebody's who is writing one */
const isTheirOwn = (dir: string) => fs.existsSync(path.join(dir, '.git'))

/** All there are or were: a new one can't be taken for one of them. Names of others' are in the published index. */
function known(root: string): Named[] {
  const out: Named[] = []
  const ours = path.join(root, 'plugins')
  for (const id of fs.existsSync(ours) ? fs.readdirSync(ours) : []) {
    const file = path.join(ours, id, 'igor.json')
    if (!fs.existsSync(file) || isTheirOwn(path.join(ours, id))) continue
    let name: unknown
    try {
      name = readJson(file).name
    } catch {} // what's wrong with it is said when it is checked itself
    out.push({ id, name: typeof name === 'string' ? name : id })
  }
  const { plugins } = JSON.parse(show(root, 'origin/plugins', 'index.json') ?? '{"plugins":[]}') as PluginIndex
  for (const { manifest } of plugins) if (!out.some((p) => p.id === manifest.id)) out.push({ id: manifest.id, name: manifest.name })
  for (const id of [...approvedIds(root), ...Object.keys(readJson(path.join(root, 'registry/pulled.json')))]) if (!out.some((p) => p.id === id)) out.push({ id, name: id })
  return out
}

const approvedIds = (root: string) =>
  fs
    .readdirSync(path.join(root, 'registry'))
    .filter((f) => f.endsWith('.json') && f !== 'pulled.json')
    .map((f) => path.basename(f, '.json'))
    .sort()

const unchangedOrNewer = (last: Approved, next: Pick<Approved, 'version' | 'sha256'>) =>
  next.sha256 === last.sha256 || isNewer(next.version, last.version) ? [] : [`It changed, so its version has to be higher than ${last.version}.`]

/** checks one on GitHub and writes registry/<id>.json; returns its path */
export async function entry(what: string, root = ROOT): Promise<string> {
  const [, repo, commit, folder = ''] = /^([^@\s]+)@([0-9a-f]{40})(?::(\S+))?$/.exec(what) ?? []
  if (!repo) throw new Error('Like this: acme/igor-tides@<the whole commit>, with :folder when the plugin is in one.')
  const where = Approved.pick({ repo: true, path: true, commit: true }).parse({ repo, commit, path: folder })
  await isTheirs(where)
  const dir = fetchPlugin(where)
  const wrong = await wrongWith(dir)
  if (wrong.length) throw new Error(wrong.join('\n'))
  const { manifest, sha256 } = packFolder(dir)
  const file = `registry/${manifest.id}.json`
  const at = path.join(root, file)
  const before = fs.existsSync(at) ? unchangedOrNewer(Approved.parse(readJson(at)), { version: manifest.version, sha256 }) : taken(manifest, known(root))
  if (before.length) throw new Error(before.join('\n'))
  fs.writeFileSync(at, `${JSON.stringify({ repo, path: folder, commit, version: manifest.version, sha256 } satisfies Approved, null, 2)}\n`)
  return file
}

// ---------------------------------------------------------------------------------------------
// Reviewing a pull request
// ---------------------------------------------------------------------------------------------

/** every value with its place: ["tools.add_place.effect", "\"external\""] */
const flat = (v: unknown, at = ''): [string, string][] => (v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => flat(x, at ? `${at}.${k}` : k)) : [[at, JSON.stringify(v)]])

function changes(old: Record<string, string>, next: Record<string, string>, say: (name: string, old?: string, next?: string) => string) {
  return [...new Set([...Object.keys(old), ...Object.keys(next)])].sort().flatMap((name) => (old[name] === next[name] ? [] : [say(name, old[name], next[name])]))
}

/** What a pull request changes in registry/, for the person who merges it. What it says is data: none of it is Markdown. */
export async function review(base: string, head: string, root = ROOT): Promise<{ ok: boolean; text: string }> {
  const rows: [string, string[]][] = []
  const wrong: string[] = []
  const done = (title: string, links: string[] = []) => {
    const block = [...rows, ['Wrong', wrong.length ? [...new Set(wrong)] : ['nothing found']] as const]
      .flatMap(([name, lines]) => lines.flatMap((l) => l.split(/\r\n?|\n/)).map((l, i) => `    ${(i ? '' : name).padEnd(12)}${l}`))
      .join('\n')
    return { ok: !wrong.length, text: [`## ${title}`, ...links, block].join('\n\n') + '\n' }
  }

  const files = git(root, 'diff', '--name-only', '--no-renames', `${base}...${head}`).split('\n').filter(Boolean)
  if (files.length === 1 && files[0] === 'registry/pulled.json') {
    const was = Pulled.parse(JSON.parse(show(root, base, files[0]) ?? '{}'))
    try {
      const is = Pulled.parse(JSON.parse(show(root, head, files[0]) ?? ''))
      rows.push(['Pulled', changes(was, is, (id, old, why) => (why ? `${id}: ${why}` : `${id}: no longer (${old})`))])
      for (const id of Object.keys(is)) if (!known(root).some((p) => p.id === id)) wrong.push(`There's no plugin ${id}.`)
    } catch (e) {
      wrong.push(`pulled.json: ${inOneLine(e)}`)
    }
    return done('Pulled plugins')
  }

  const id = /^registry\/([a-z][a-z0-9]{0,23})\.json$/.exec(files[0] ?? '')?.[1]
  if (!id || files.length > 1) {
    wrong.push('A pull request is for one plugin, and only changes its file in registry/.', ...files)
    return done('Not one plugin')
  }

  const text = show(root, head, files[0])
  if (!text) {
    wrong.push(`The file stays, so that nobody else gets the id. To stop ${id}, put it in registry/pulled.json.`)
    return done(id)
  }
  const links: string[] = []
  let title = id
  try {
    const next = Approved.parse(JSON.parse(text))
    const approved = show(root, base, files[0])
    const last = approved && Approved.parse(JSON.parse(approved))
    title = `${id} ${last ? `${last.version} → ` : ''}${next.version}`
    links.push(`[The code](${treeUrl(next.repo, next.commit, next.path)})`)
    if (last && last.repo === next.repo) links.push(`[What changed since the last approved one](https://github.com/${next.repo}/compare/${last.commit}...${next.commit})`)
    rows.push(['From', [next.repo + (!last || last.repo === next.repo ? '' : `, and not ${last.repo} any more`)]])

    const back =
      !!last &&
      git(root, 'log', '--format=%H', base, '--', files[0])
        .split('\n')
        .slice(1)
        .some((rev) => show(root, rev, files[0]) === text)
    if (back) rows.push(['Back', ['to a version that was approved before']])

    await isTheirs(next)
    const dir = fetchPlugin(next)
    wrong.push(...(await wrongWith(dir)))
    const pack = packFolder(dir)
    const { manifest } = pack
    if (manifest.id !== id) wrong.push(`igor.json says "${manifest.id}".`)
    if (manifest.version !== next.version) wrong.push(`igor.json says version ${manifest.version}.`)
    if (pack.sha256 !== next.sha256) wrong.push(`Its sha256 is ${pack.sha256}. \`bun plugins entry\` writes the file.`)
    if (Object.hasOwn(readJson(path.join(root, 'registry/pulled.json')), id)) rows.push(['Pulled', ['yes, and this one stays so, too, until registry/pulled.json says otherwise']])
    if (!last) wrong.push(...taken(manifest, known(root)))
    else if (!back) wrong.push(...unchangedOrNewer(last, next))

    let old: Pack | null = null
    if (last) {
      const bytes = show(root, 'origin/plugins', packFile(id, last.sha256))
      if (bytes === null) throw new Error(`${last.version} isn't published, so there is nothing to compare with. Run plugins-publish first.`)
      old = openPack(bytes, last.sha256)
    }
    const nothing: Manifest = { ...manifest, tools: {}, server: undefined, hosts: undefined, fields: undefined, oauth: undefined, unofficial: undefined }
    const can = more(old?.manifest ?? nothing, manifest)
    rows.push(['Owners see', can.length ? can : ['nothing: it updates by itself']])
    const said = changes(Object.fromEntries(old ? flat(old.manifest) : []), Object.fromEntries(flat(manifest)), (name, a, b) => `${name}: ${[a, b ?? 'gone'].filter(Boolean).join(' → ')}`)
    rows.push(['igor.json', said])
    rows.push(['Files', changes(old?.files ?? {}, pack.files, (name, a, b) => `${name}${!b ? ', gone' : a && b ? ', changed' : ''}`)])
  } catch (e) {
    wrong.push(inOneLine(e))
  }
  return done(title, links)
}

// ---------------------------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------------------------

/** commits on main: the index with more of them is the newer one */
export function commits(root = ROOT): number {
  if (git(root, 'rev-parse', '--is-shallow-repository') === 'true') throw new Error('This checkout has only some of the commits: it needs fetch-depth: 0.')
  return Number(git(root, 'rev-list', '--count', 'HEAD'))
}

/** what igor has in plugins/, for the branch and for the app */
export function official(wrong: (id: string, why: string) => void, root = ROOT): { entry: IndexEntry; pack: Pack }[] {
  return officialPacks(path.join(root, 'plugins'), wrong).map((pack) => {
    const folder = `plugins/${pack.manifest.id}`
    // the last commit that changed it, so that others leave its entry as it is
    return { pack, entry: entryOf(pack, null, treeUrl(REPO, git(root, 'log', '-1', '--format=%H', '--', folder), folder)) }
  })
}

/** index.json, one plugin a line, and the packs that aren't there yet */
export function writeIndex(dir: string, index: PluginIndex, packs: Pack[]): void {
  fs.mkdirSync(path.join(dir, 'packs'), { recursive: true })
  for (const p of packs) {
    const file = path.join(dir, packFile(p.manifest.id, p.sha256))
    if (!fs.existsSync(file)) fs.writeFileSync(file, p.bytes)
  }
  const { n, plugins, pulled } = index
  fs.writeFileSync(path.join(dir, 'index.json'), `{"n":${n},"pulled":${JSON.stringify(pulled)},"plugins":[\n${plugins.map((p) => JSON.stringify(p)).join(',\n')}\n]}\n`)
}

/** Runs nothing of a plugin. One that can't be had is left out, which changes nothing for who has it, and is returned. */
export async function publish(dir: string, root = ROOT): Promise<string[]> {
  const wrong: string[] = []
  const pulled = Pulled.parse(readJson(path.join(root, 'registry/pulled.json')))
  const all = official((id, why) => wrong.push(`${id}: ${why}`), root)
  for (const id of approvedIds(root)) {
    if (Object.hasOwn(pulled, id)) continue
    try {
      const a = Approved.parse(readJson(path.join(root, 'registry', `${id}.json`)))
      const there = path.join(dir, packFile(id, a.sha256))
      const pack = fs.existsSync(there) ? openPack(fs.readFileSync(there, 'utf8'), a.sha256) : packFolder(fetchPlugin(a))
      if (pack.sha256 !== a.sha256 || pack.manifest.id !== id) throw new Error("it isn't what was approved.")
      if (fs.existsSync(path.join(root, 'plugins', id))) throw new Error('one of ours has that id.')
      all.push({ pack, entry: entryOf(pack, a.repo.split('/')[0], treeUrl(a.repo, a.commit, a.path)) })
    } catch (e) {
      wrong.push(`${id}: ${inOneLine(e)}`)
    }
  }
  const out = all.filter((p) => !Object.hasOwn(pulled, p.pack.manifest.id))
  const index = { n: commits(root), plugins: out.map((p) => p.entry), pulled }
  writeIndex(
    dir,
    index,
    out.map((p) => p.pack),
  )
  return wrong
}

// ---------------------------------------------------------------------------------------------
// Writing one
// ---------------------------------------------------------------------------------------------

/** as the formatter has it */
const json = (v: unknown) => `${JSON.stringify(v, null, 2).replace(/\[\s+("[^"]*")\s+\]/g, '[$1]')}\n`
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#3b82f6"/></svg>\n`

const CODE = `import { definePlugin, tool, z } from 'igor/plugin'

export default definePlugin({
  tools: {
    hello: tool({
      about: 'Says hello to somebody.',
      input: { name: z.string() },
      run: async ({ name }, { owner, signal }) => {
        const res = await fetch(\`https://api.example.com/hello?name=\${encodeURIComponent(name)}&from=\${encodeURIComponent(owner.name)}\`, { signal })
        if (!res.ok) throw new Error(\`The service answered \${res.status}.\`)
        return res.json()
      },
    }),
  },
})
`
const CODE_TEST = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import plugin from './index'

const igor = { values: {}, owner: { name: 'Sam', timezone: 'Europe/Lisbon' }, dir: '/', signal: new AbortController().signal }

test('hello', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string) => Response.json({ asked: url }))
  assert.deepEqual(await plugin.tools!.hello.run({ name: 'Ana' }, igor), { asked: 'https://api.example.com/hello?name=Ana&from=Sam' })
})
`

export function create(id: string, kind: string, root = ROOT): string[] {
  if (!PLUGIN_ID.test(id) || RESERVED_IDS.has(id)) throw new Error('An id is up to 24 small letters and digits, starts with a letter, and isn’t a word igor uses itself.')
  if (kind !== 'server' && kind !== 'code') throw new Error('server (the service has an MCP server) or code?')
  const dir = path.join(root, 'plugins', id)
  const about = { id, version: '1.0.0', api: 1, name: id[0].toUpperCase() + id.slice(1), about: 'What it’s for.', category: 'other' }
  const files: Record<string, string> =
    kind === 'server'
      ? { 'igor.json': json({ ...about, server: { url: 'https://mcp.example.com/mcp' }, oauth: {}, tools: { search: 'read' } }) }
      : { 'igor.json': json({ ...about, hosts: ['api.example.com'], tools: { hello: 'read' } }), 'index.ts': CODE, 'index.test.ts': CODE_TEST }
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  fs.mkdirSync(dir)
  return Object.entries({ ...files, 'icon.svg': ICON }).map(([name, text]) => {
    fs.writeFileSync(path.join(dir, name), text)
    return path.join('plugins', id, name)
  })
}

/** the rules for folders in plugins/: what's wrong, by id */
export async function check(ids: string[], o: { tests: boolean }, root = ROOT): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {}
  const all = known(root)
  for (const id of ids) {
    const dir = path.join(root, 'plugins', id)
    const other = isTheirOwn(dir)
    const wrong = problems(dir, other)
    out[id] = wrong
    if (wrong.length) continue
    const m = parseManifest(fs.readFileSync(path.join(dir, 'igor.json'), 'utf8'))
    if (m.id !== id) wrong.push(`igor.json says "${m.id}".`)
    const isApproved = approvedIds(root).includes(id)
    if (other && !isApproved) wrong.push(...taken(m, all))
    if (!other && all.some((p) => p.id !== id && p.name === m.name)) wrong.push(`There is another ${m.name}.`)
    if (!other && isApproved) wrong.push('Somebody else has that id: it is in registry/.')
    if (m.hosts) wrong.push(...(await starts(packFolder(dir))), ...(o.tests ? tests(dir) : []))
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Asking a server, without an account
// ---------------------------------------------------------------------------------------------

/** whether it answers, how one signs in, and whether igor can register itself there with either way back */
export async function probe(url: string): Promise<string[]> {
  const { BACK_PATH } = await import('../src/server/plugins/oauth')
  const { discoverAuthorizationServerMetadata, discoverOAuthProtectedResourceMetadata, registerClient } = await import('@modelcontextprotocol/sdk/client/auth.js')
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
  const client = new Client({ name: 'igor', version: '1' })
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(url)), { timeout: 20_000 })
    const { tools } = await client.listTools(undefined, { timeout: 20_000 })
    const hints = (a: (typeof tools)[number]['annotations']) => (a?.readOnlyHint ? 'reads' : a?.destructiveHint === false ? 'changes' : a?.destructiveHint ? 'destroys' : 'says nothing')
    return ['It answers without signing in.', ...tools.map((t) => `${t.name}: ${hints(t.annotations)}`)]
  } catch (e) {
    const out = [`Without signing in: ${(e as Error).message.slice(0, 200)}`]
    const about = await discoverOAuthProtectedResourceMetadata(url).catch(() => undefined)
    const server = about?.authorization_servers?.[0] ?? new URL('/', url).href
    const metadata = await discoverAuthorizationServerMetadata(server).catch(() => undefined)
    if (!metadata) return [...out, 'It says nothing about signing in: it needs a key, or it isn’t an MCP server.']
    out.push(`One signs in at ${metadata.issuer}${about?.scopes_supported ? `, for ${about.scopes_supported.join(' ')}` : ''}.`)
    if ('device_authorization_endpoint' in metadata) out.push('It signs in with a code, too.')
    if (!metadata.registration_endpoint) return [...out, 'igor can’t register itself there: it takes a client of the project’s or the owner’s.']
    for (const home of ['http://localhost:7420', 'https://igor.example.com']) {
      const clientMetadata = { client_name: 'igor', redirect_uris: [home + BACK_PATH], grant_types: ['authorization_code', 'refresh_token'], token_endpoint_auth_method: 'none' }
      const r = await registerClient(server, { metadata, clientMetadata }).then(
        () => 'takes',
        (e: Error) => `refuses (${e.message.slice(0, 200)})`,
      )
      out.push(`It ${r} ${home}.`)
    }
    return out
  } finally {
    await client.close()
  }
}

async function main([command, ...args]: string[]): Promise<boolean> {
  // what starts a plugin keeps things in igor's home: never in the one of whoever runs this
  process.env.IGOR_HOME = tempDir()
  const usage = () => {
    throw new Error(`bun plugins new <id> server|code · check [<id>…] · try · probe <id> · entry <owner/repo>@<commit>[:folder] · review <base> <head> · publish <folder>`)
  }
  if (command === 'new' && args[0]) console.log(create(args[0], args[1]).join('\n'))
  else if (command === 'check') {
    const ids = args.length ? args : fs.readdirSync(path.join(ROOT, 'plugins')).filter((id) => fs.existsSync(path.join(ROOT, 'plugins', id, 'igor.json')))
    const wrong = await check(ids, { tests: true })
    for (const [id, why] of Object.entries(wrong)) console.log(why.length ? why.map((w) => `${id}: ${w}`).join('\n') : `${id}: fine`)
    return Object.values(wrong).every((w) => !w.length)
  } else if (command === 'try') {
    const { IGOR_HOME: _, ...env } = process.env
    const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd: ROOT, env, stdio: 'inherit' }).status === 0
    return run('run', 'build') && run('src/server/dev-core.ts', '--open')
  } else if (command === 'probe' && args[0]) {
    const { server } = parseManifest(fs.readFileSync(path.join(ROOT, 'plugins', args[0], 'igor.json'), 'utf8'))
    if (!server?.url.startsWith('https:') || server.url.includes('{')) throw new Error('It has no server with an address of its own.')
    console.log((await probe(server.url)).join('\n'))
  } else if (command === 'entry' && args[0]) console.log(await entry(args[0]))
  else if (command === 'review' && args[1]) {
    const { ok, text } = await review(args[0], args[1])
    console.log(text)
    return ok
  } else if (command === 'publish' && args[0]) {
    const wrong = await publish(path.resolve(args[0]))
    for (const w of wrong) console.log(`::error::${w}`)
    return !wrong.length
  } else usage()
  return true
}

if (import.meta.main)
  main(process.argv.slice(2)).then(
    (ok) => process.exit(ok ? 0 : 1),
    (e) => {
      console.error(inOneLine(e))
      process.exit(1)
    },
  )
