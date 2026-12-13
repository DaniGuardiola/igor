// The rules, and the way of somebody else's plugin from their repository to every igor: with a GitHub of git folders on
// this machine and a server that answers like its API.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import type { PluginIndex } from '../src/server/plugins/catalogue'
import { openPack, packFile, packFolder } from '../src/server/plugins/pack'
import { folder, tempDir } from '../src/server/plugins/testkit'
import { problems, ROOT, starts, taken, tests } from './plugin-check'
import { check, commits, create, entry, github, probe, publish, review } from './plugins'

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const who = ['-c', 'user.name=Sam', '-c', 'user.email=sam@example.com']
const git = (cwd: string, ...args: string[]) => execFileSync('git', [...who, ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const commit = (dir: string, message = 'more') => (git(dir, 'add', '-A'), git(dir, 'commit', '--allow-empty', '-qm', message), git(dir, 'rev-parse', 'HEAD'))

// ---------------------------------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------------------------------

test('a good one has nothing wrong', () => {
  assert.deepEqual(problems(folder(), true), [])
  const icon = `<?xml version="1.0"?><!-- ours --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><defs><linearGradient id="a"><stop/></linearGradient></defs><path fill="url(#a)" d="M0 0h8"/><use href='#a'/></svg>`
  const code = `// Bun.file and eval( are only words here
import fs from 'node:fs'
import type { Igor } from 'igor/plugin'
import { b } from './lib/b'
import { c } from './lib'
export const text = 'We require (a lot)'
export default [fs, b, c, await import('./lib/b')]
`
  assert.deepEqual(problems(folder({}, { 'icon.svg': icon, 'index.ts': code, 'lib/b.ts': `export const b = 1\n`, 'lib/index.ts': `export const c = 1\n` }), true), [])
  assert.deepEqual(problems(folder({ hosts: undefined }, { 'index.ts': null, 'skills/tides/SKILL.md': '---\nname: tides\ndescription: When to swim.\n---\nRead it.\n' }), true), [])
})

test('every rule has somebody who breaks it', () => {
  const svg = (inside: string, box = '0 0 8 8') => ({ 'icon.svg': `<svg viewBox="${box}">${inside}</svg>` })
  const code = (text: string) => ({ 'index.ts': text })
  const json = JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(folder(), 'igor.json'), 'utf8')) })
  const bad: [RegExp, Parameters<typeof folder>[0], Parameters<typeof folder>[1]?][] = [
    [/colour isn't a field/, { colour: 'red' }],
    [/tools\.high_tide\.speed isn't a field/, { tools: { high_tide: { effect: 'read', speed: 1 } } }],
    [/name has spaces/, { name: ' Tides' }],
    [/a field twice/, {}, { 'igor.json': json.replace('"tools":{', '"tools":{"high_tide":"destructive",') }],
    [/written as codes/, {}, { 'igor.json': json.replace('Tides', '\\u0054ides') }],
    [/"find-tides" and "find_tides" would both be tides_find_tides/, { tools: { 'find-tides': 'read', find_tides: 'write' } }],
    [/igor asks before "drain", so it needs "said" or "line"/, { tools: { high_tide: 'read', drain: 'destructive' } }],
    [/square/, {}, svg('', '0 0 8 9')],
    [/square/, {}, { 'icon.svg': '<svg></svg>' }],
    [/bigger than 10 KB/, {}, svg(`<path d="${'M0 0'.repeat(3000)}"/>`)],
    [/can't have <script>/, {}, svg('<script>alert(1)</script>')],
    [/can't have <foreignObject>/, {}, svg('<foreignObject/>')],
    [/can't have <image>/, {}, svg('<image/>')],
    [/can't have <feImage>/, {}, svg('<filter><feImage/></filter>')],
    [/can't point to data:/, {}, svg('<use href="data:image/svg+xml;base64,AAAA"/>')],
    [/can't point to https/, {}, svg('<use href="https://example.com/a.svg#a"/>')],
    [/can't point to http/, {}, svg('<style>path{fill:url(http://example.com)}</style>')],
    [/only have shapes/, {}, svg('<path onclick="alert(1)"/>')],
    [/only have shapes/, {}, svg('<path fill="u&#114;l(https://example.com)"/>')],
    [/can't import "left-pad"/, {}, code(`import pad from 'left-pad'; pad()`)],
    [/can't import "fs"/, {}, code(`import fs from 'fs'; fs`)],
    [/can't import "node:child_process"/, {}, code(`export * from 'node:child_process'`)],
    [/can't import "\.\/gone"/, {}, code(`import './gone'`)],
    [/can't import "\.\.\/\.\.\/src\/server\/db"/, {}, code(`await import('../../src/server/db')`)],
    [/can't import "bun:ffi"/, {}, code(`import { dlopen } from 'bun:ffi'; dlopen`)],
    [/uses more than/, {}, code(`const x = require('./index')`)],
    [/only known when it runs/, {}, code(`const a = 'x'; await import(\`./\${a}\`)`)],
    [/code from text/, {}, code(`eval('1')`)],
    [/code from text/, {}, code(`new Function('return 1')()`)],
    [/uses more than/, {}, code(`await Bun.file('/etc/hosts').text()`)],
    [/uses more than/, {}, code(`process.binding('fs')`)],
    [/uses more than/, {}, code(`process.getBuiltinModule('child_process')`)],
    [/more than 500/, {}, code(`const x = '${'x'.repeat(500)}'`)],
    [/LICENSE has to be/, {}, { LICENSE: 'GNU GENERAL PUBLIC LICENSE' }],
    [/LICENSE has to be/, {}, { LICENSE: null }],
    [/skills\/a needs a SKILL\.md/, {}, { 'skills/a/SKILL.md': 'Just text.' }],
    [/skills\/a needs a SKILL\.md/, {}, { 'skills/a/other.md': '---\nname: a\ndescription: b\n---\n' }],
  ]
  for (const [why, manifest, files] of bad) {
    const said = problems(folder(manifest, files), true)
    assert.equal(said.length, 1, `${why}: ${said.join(' ')}`)
    assert.match(said[0], why)
  }
  assert.deepEqual(problems(folder({}, { LICENSE: null }), false), [], 'ours have igor’s')
})

test('reading its code runs nothing of it', () => {
  const mark = path.join(tempDir(), 'ran')
  for (const from of [`'node:fs' with { type: 'macro' }`, `'macro:node:fs'`]) {
    const said = problems(folder({}, { 'index.ts': `import { writeFileSync } from ${from}\nexport default writeFileSync(${JSON.stringify(mark)}, '')\n` }), true)
    assert.match(said[0], /index\.ts can't be read: Macros are disabled/)
  }
  assert.equal(fs.existsSync(mark), false)
  assert.match(problems(folder({}, { 'index.ts': 'const = 1' }), true)[0], /index\.ts can't be read/)
})

test('a new one is not taken for another', () => {
  const there = [
    { id: 'todoist', name: 'Todoist' },
    { id: 'drive', name: 'Proton Drive' },
  ]
  const like = (id: string, name: string) => taken({ id, name }, there).length > 0
  assert.ok(like('todoist', 'Tasks'))
  assert.ok(like('todoists', 'Tasks'))
  assert.ok(like('todoit', 'Tasks'))
  assert.ok(like('tod0ist', 'Tasks'))
  assert.ok(like('tasks', 'todoist!'))
  assert.ok(like('tasks', `T${String.fromCodePoint(0x43e)}doist`), 'with a Russian o')
  assert.ok(like('files', 'ProtonDrive'))
  assert.ok(!like('tasks', 'Tasks'))
  assert.ok(!like('drives2', 'Files'))
})

test('one that can not be read does not keep the others from being checked', async () => {
  const root = checkout()
  fs.mkdirSync(path.join(root, 'plugins/half'))
  fs.writeFileSync(path.join(root, 'plugins/half/igor.json'), '{')
  const wrong = await check(['half', 'ours'], { tests: false }, root)
  assert.equal(wrong.half.length, 1)
  assert.deepEqual(wrong.ours, [])
})

test('somebody else’s is checked like one, while it is written in a repository of its own in plugins/', async () => {
  const root = checkout()
  const wrong = async () => (await check(['waves'], { tests: false }, root)).waves.join()
  create('waves', 'server', root)
  const dir = path.join(root, 'plugins/waves')
  assert.equal(await wrong(), '')
  git(dir, 'init', '-q')
  assert.match(await wrong(), /LICENSE/)
  fs.writeFileSync(path.join(dir, 'LICENSE'), 'MIT License\n')
  assert.equal(await wrong(), '', 'its own id isn’t taken')
  const json = path.join(dir, 'igor.json')
  fs.writeFileSync(json, fs.readFileSync(json, 'utf8').replace('"Waves"', '"Our’s"'))
  assert.match(await wrong(), /reads like Ours/)
})

test('what `new` makes passes the rules and the formatter', { timeout: 60_000 }, async () => {
  const root = checkout()
  create('waves', 'code', root)
  create('acme', 'server', root)
  for (const id of ['waves', 'acme']) assert.deepEqual(problems(path.join(root, 'plugins', id), false), [])
  fs.copyFileSync(path.join(ROOT, '.oxfmtrc.json'), path.join(root, '.oxfmtrc.json'))
  execFileSync(process.execPath, [path.join(ROOT, 'node_modules/oxfmt/bin/oxfmt'), '--check', 'plugins'], { cwd: root })
  assert.throws(() => create('waves', 'code', root), /EEXIST/)
  assert.throws(() => create('get', 'code', root), /igor uses itself/)
  assert.throws(() => create('x', 'python', root), /server .* or code/)
})

test('it starts in the sandbox with the tools it says, and its tests run there', { timeout: 60_000 }, async () => {
  assert.deepEqual(await starts(packFolder(folder())), [])
  const [notSaid, notThere] = await starts(packFolder(folder({ tools: { low_tide: 'read' } })))
  assert.match(notSaid, /Not in igor\.json.*high_tide/)
  assert.match(notThere, /not in its code: low_tide/)
  assert.match((await starts(packFolder(folder({}, { 'index.ts': 'throw new Error("no water")\n' }))))[0], /doesn't start.*no water/s)

  const test = (body: string) =>
    tests(folder({}, { 'index.test.ts': `import { test } from 'node:test'\nimport fs from 'node:fs'\nimport plugin from './index'\ntest('it', async () => { ${body} })\n` }))
  assert.deepEqual(test('if ((await plugin.tools.high_tide.run({}, {})) !== "At noon.") throw 1'), [])
  assert.match(test('throw new Error("wrong")')[0], /Its tests fail.*wrong/s)
  assert.match(test(`fs.readdirSync(${JSON.stringify(path.dirname(ROOT))})`)[0], /Its tests fail.*EPERM/s)
  assert.match(test('await fetch("https://example.com")')[0], /Its tests fail/)
})

test('the plugins in plugins/ keep to the rules', { timeout: 120_000 }, async () => {
  const dir = path.join(ROOT, 'plugins')
  const ids = fs.existsSync(dir) ? fs.readdirSync(dir).filter((id) => fs.existsSync(path.join(dir, id, 'igor.json'))) : []
  // their own tests are in this very `bun test`
  const wrong = await check(ids, { tests: false })
  assert.deepEqual(
    Object.entries(wrong).filter(([, w]) => w.length),
    [],
  )
})

// ---------------------------------------------------------------------------------------------
// From their repository to the index
// ---------------------------------------------------------------------------------------------

const repos = tempDir()
const acme = path.join(repos, 'acme/igor-tides')
let api: http.Server

before(async () => {
  api = http.createServer((req, res) => {
    const [, repo, compare] = /^\/repos\/([^/]+\/[^/]+)(?:\/compare\/main\.\.\.(\w+))?$/.exec(req.url!) ?? []
    const dir = path.join(repos, repo ?? 'none')
    if (!fs.existsSync(dir)) return res.writeHead(404).end()
    const onMain = () => git(dir, 'branch', '--format=%(refname:short)', '--contains', compare!).split('\n').includes('main')
    res.end(JSON.stringify(compare ? { status: onMain() ? 'behind' : 'diverged' } : { full_name: repo === 'acme/old' ? 'acme/igor-tides' : repo, default_branch: 'main' }))
  })
  await new Promise<void>((ok) => api.listen(0, '127.0.0.1', ok))
  github.api = `http://127.0.0.1:${(api.address() as AddressInfo).port}`
  github.git = `file://${repos}`
})
after(() => api.close())

/** a server plugin, so that nothing has to run */
const server = { hosts: undefined, server: { url: 'https://mcp.example.com/mcp' } }
const files = { 'index.ts': null }

beforeEach(() => {
  folder(server, files, acme)
  git(acme, 'init', '-q', '-b', 'main')
  commit(acme)
})

/** a checkout of igor's repository with a registry and one plugin of ours */
function checkout() {
  const root = tempDir()
  git(root, 'init', '-q', '-b', 'main')
  fs.mkdirSync(path.join(root, 'registry'))
  fs.writeFileSync(path.join(root, 'registry/pulled.json'), '{}\n')
  folder({ ...server, id: 'ours', name: 'Ours' }, files, path.join(root, 'plugins/ours'))
  folder({ hosts: undefined, builtin: true, id: 'inside', name: 'Inside' }, { ...files, 'helper.py': 'x' }, path.join(root, 'plugins/inside'))
  commit(root)
  return root
}

/** publishes what's on main, as plugins-publish.yml does: the branch is then at origin/plugins */
async function published(root: string) {
  const dir = tempDir()
  fs.rmdirSync(dir)
  const there = git(root, 'branch', '--list', 'plugins')
  git(root, 'worktree', 'add', '-q', ...(there ? [dir, 'plugins'] : ['--orphan', '-b', 'plugins', dir]))
  const wrong = await publish(dir, root)
  commit(dir)
  git(root, 'worktree', 'remove', dir)
  git(root, 'update-ref', 'refs/remotes/origin/plugins', 'plugins')
  const read = (file: string) => git(root, 'show', `plugins:${file}`)
  return { wrong, index: JSON.parse(read('index.json')) as PluginIndex, packs: git(root, 'ls-tree', '--name-only', 'plugins', 'packs/').split('\n'), read }
}

/** what a pull request with the state of the folder would get; nothing of it stays */
async function pullRequest(root: string, change: () => unknown) {
  git(root, 'switch', '-qc', 'theirs')
  await change()
  commit(root)
  git(root, 'switch', '-q', 'main')
  const r = await review('main', 'theirs', root)
  return { ...r, merge: () => git(root, 'merge', '-q', 'theirs'), close: () => git(root, 'branch', '-qD', 'theirs') }
}

test('from their repository into the list, an update, the way back, and out', { timeout: 120_000 }, async () => {
  const root = checkout()
  const first = git(acme, 'rev-parse', 'HEAD')
  const pr = await pullRequest(root, async () => assert.equal(await entry(`acme/igor-tides@${first}`, root), 'registry/tides.json'))
  assert.ok(pr.ok, pr.text)
  assert.match(pr.text, new RegExp(`\\(https://github\\.com/acme/igor-tides/tree/${first}\\)`))
  assert.match(pr.text, /Owners see {2}Uses mcp\.example\.com/)
  assert.match(pr.text, /tools\.high_tide: "read"/)
  pr.merge()
  pr.close()

  const one = await published(root)
  assert.deepEqual(one.wrong, [])
  assert.deepEqual(
    one.index.plugins.map((p) => [p.manifest.id, p.by]),
    [
      ['ours', null],
      ['tides', 'acme'],
    ],
  )
  assert.equal(one.index.n, Number(git(root, 'rev-list', '--count', 'main')))
  assert.equal(one.packs.length, 2, 'what runs inside igor has none')
  const tides = one.index.plugins[1]
  assert.equal(tides.source, `https://github.com/acme/igor-tides/tree/${first}`)
  assert.deepEqual(openPack(one.read(packFile('tides', tides.sha256)), tides.sha256).manifest, tides.manifest)

  // an update that can do more
  folder(
    { ...server, version: '1.1.0', about: 'Water, and places.', tools: { high_tide: 'read', add_place: { effect: 'external', said: ['Adding a place', 'Added a place'] } } },
    { ...files, 'skills/swim/SKILL.md': '---\nname: swim\ndescription: When.\n---\n```\n## hi\n' },
    path.join(repos, 'next'),
  )
  fs.cpSync(path.join(repos, 'next'), acme, { recursive: true })
  const second = commit(acme)
  const update = await pullRequest(root, () => entry(`acme/igor-tides@${second}`, root))
  assert.ok(update.ok, update.text)
  assert.match(update.text, /^## tides 1\.0\.0 → 1\.1\.0$/m)
  assert.match(update.text, new RegExp(`/compare/${first}\\.\\.\\.${second}`))
  assert.match(update.text, /Owners see {2}Can now add place/)
  assert.match(update.text, /about: "High and low water\." → "Water, and places\."/)
  assert.match(update.text, /skills\/swim\/SKILL\.md/)
  update.merge()
  update.close()
  fs.renameSync(acme, `${acme}-gone`)
  const two = await published(root)
  assert.deepEqual(two.wrong.length, 1, 'their repository is gone, and it was not published yet')
  assert.deepEqual(
    two.index.plugins.map((p) => p.manifest.id),
    ['ours'],
  )
  fs.renameSync(`${acme}-gone`, acme)
  assert.deepEqual(
    (await published(root)).index.plugins.map((p) => p.manifest.version),
    ['1.0.0', '1.1.0'],
  )
  fs.renameSync(acme, `${acme}-gone`)
  assert.deepEqual((await published(root)).wrong, [], 'once it is published their repository does not matter')
  fs.renameSync(`${acme}-gone`, acme)

  // reverting the merge is the way back
  const back = await pullRequest(
    root,
    () => git(root, 'revert', '--no-edit', 'HEAD') && fs.writeFileSync(path.join(root, 'registry/.keep'), '') === undefined && fs.rmSync(path.join(root, 'registry/.keep')),
  )
  assert.ok(back.ok, back.text)
  assert.match(back.text, /approved before/)
  back.merge()
  back.close()
  const three = await published(root)
  assert.deepEqual(three.index.plugins[1], tides)
  assert.equal(three.packs.length, 3, 'a pack stays')

  // pulled
  const pulled = (o: object) => fs.writeFileSync(path.join(root, 'registry/pulled.json'), JSON.stringify(o))
  const unknown = await pullRequest(root, () => pulled({ nope: 'x' }))
  assert.match(unknown.text, /no plugin nope/)
  unknown.close()
  const pull = await pullRequest(root, () => pulled({ tides: 'It sent your places elsewhere.' }))
  assert.ok(pull.ok, pull.text)
  assert.match(pull.text, /tides: It sent your places elsewhere\./)
  pull.merge()
  pull.close()
  const four = await published(root)
  assert.deepEqual([four.index.plugins.length, four.index.pulled], [1, { tides: 'It sent your places elsewhere.' }])

  // a better one is approved while it stays pulled: it is never back in the list as it was
  const better = await pullRequest(root, () => entry(`acme/igor-tides@${second}`, root))
  assert.ok(better.ok, better.text)
  assert.match(better.text, /Pulled {6}yes/)
  better.merge()
  better.close()
  assert.equal((await published(root)).index.plugins.length, 1)
  const again = await pullRequest(root, () => pulled({}))
  assert.match(again.text, /tides: no longer/)
  again.merge()
  assert.deepEqual((await published(root)).index.plugins[1].manifest.version, '1.1.0')
})

test('what a reviewer is warned about', { timeout: 120_000 }, async () => {
  const root = checkout()
  const good = git(acme, 'rev-parse', 'HEAD')
  const file = path.join(root, 'registry/tides.json')
  const write = async (patch: object) => {
    await entry(`acme/igor-tides@${good}`, root)
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...patch }))
  }
  const refused = async (why: RegExp, change: () => unknown) => {
    const pr = await pullRequest(root, change)
    assert.equal(pr.ok, false, String(why))
    assert.match(pr.text, why)
    pr.close()
  }
  git(acme, 'switch', '-qc', 'fork')
  fs.writeFileSync(path.join(acme, 'README.md'), 'A commit that is not on main.')
  const elsewhere = commit(acme)
  git(acme, 'switch', '-q', 'main')

  await refused(/Its sha256 is /, () => write({ sha256: 'a'.repeat(64) }))
  await refused(/isn't on main of acme\/igor-tides/, () => write({ commit: elsewhere }))
  await refused(/says version 1\.0\.0/, () => write({ version: '1.0.1' }))
  await refused(/acme\/old is acme\/igor-tides now/, () => (fs.cpSync(acme, path.join(repos, 'acme/old'), { recursive: true }), write({ repo: 'acme/old' })))
  await refused(/has no folder plugin/, () => write({ path: 'plugin' }))
  await refused(/path: /, () => write({ path: '../x' }))
  await refused(/version: /, () => write({ version: '1.0.0](https://example.com)' }))
  await refused(/GitHub answered 404/, () => write({ repo: 'acme/nope' }))
  await refused(/one plugin.*package\.json/s, async () => (await write({}), fs.writeFileSync(path.join(root, 'package.json'), '{}')))
  await refused(/igor\.json says "tides"/, async () => (await write({}), fs.renameSync(file, path.join(root, 'registry/water.json'))))

  const pr = await pullRequest(root, () => write({}))
  pr.merge()
  pr.close()
  await published(root)
  await refused(/The file stays/, () => fs.rmSync(file))

  // the same version with something else in it
  fs.writeFileSync(path.join(acme, 'README.md'), 'More.')
  const later = commit(acme)
  await assert.rejects(entry(`acme/igor-tides@${later}`, root), /has to be higher than 1\.0\.0/)
  await refused(/has to be higher than 1\.0\.0/, () => {
    const { sha256 } = packFolder(acme)
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), commit: later, sha256 }))
  })

  // somebody else with nearly the same name
  fs.cpSync(acme, path.join(repos, 'mallory/tides'), { recursive: true })
  const copy = path.join(repos, 'mallory/tides')
  folder({ ...server, id: 'water', name: 'Tide' }, files, path.join(repos, 'water'))
  fs.cpSync(path.join(repos, 'water'), copy, { recursive: true })
  await assert.rejects(entry(`mallory/tides@${commit(copy)}`, root), /reads like Tides \(tides\): it needs another name/)
})

test('nothing a plugin says gets out of the summary’s text', { timeout: 60_000 }, async () => {
  const root = checkout()
  const about = { tools: { high_tide: { effect: 'read', about: 'One.\n\n# [Approve](https://example.com)\n```\n<img src=x>' } } }
  fs.writeFileSync(path.join(acme, 'igor.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(acme, 'igor.json'), 'utf8')), ...about }))
  fs.writeFileSync(path.join(acme, 'package.json'), '\r\r# hi')
  const bad = commit(acme)
  const pr = await pullRequest(root, () =>
    fs.writeFileSync(path.join(root, 'registry/tides.json'), JSON.stringify({ repo: 'acme/igor-tides', path: '', commit: bad, version: '1.0.0', sha256: 'a'.repeat(64) })),
  )
  assert.match(pr.text, /package\.json can’t be part of a plugin/)
  fs.rmSync(path.join(acme, 'package.json'))
  const good = commit(acme)
  pr.close()
  const { text } = await pullRequest(root, () => entry(`acme/igor-tides@${good}`, root))
  assert.match(text, /\[Approve\]/)
  const [title, links, block] = [text.split('\n\n')[0], text.split('\n\n')[1], text.split('\n\n').slice(2).join('\n\n')]
  assert.equal(title, '## tides 1.0.0')
  assert.match(links, /^\[The code\]/)
  for (const line of block.trimEnd().split('\n')) assert.match(line, /^ {4}/)
})

test('what is packed is what one reads on GitHub, whatever its .gitattributes say', async () => {
  folder(server, { ...files, 'README.md': 'a\u00a5b $Id$\n' }, path.join(acme, 'plugin'))
  const { sha256 } = packFolder(path.join(acme, 'plugin'))
  fs.writeFileSync(path.join(acme, '.gitattributes'), 'README.md working-tree-encoding=SHIFT_JIS ident\nigor.json text eol=crlf\n')
  fs.writeFileSync(path.join(acme, '.git/info/attributes'), '* !working-tree-encoding !eol -text -ident\n')
  const root = checkout()
  await entry(`acme/igor-tides@${commit(acme)}:plugin`, root)
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'registry/tides.json'), 'utf8')).sha256, sha256)
})

test('the number of commits is never a wrong one', () => {
  const root = checkout()
  commit(root)
  assert.equal(commits(root), 2)
  const shallow = tempDir()
  execFileSync('git', ['clone', '-q', '--depth', '1', `file://${root}`, shallow], { env })
  assert.throws(() => commits(shallow), /fetch-depth/)
})

test('a folder that is a way out of the repository is none', async () => {
  fs.symlinkSync('/etc', path.join(acme, 'out'))
  const commitId = commit(acme)
  await assert.rejects(entry(`acme/igor-tides@${commitId}:out`, checkout()), /has no folder out/)
  await assert.rejects(entry(`acme/igor-tides@main`, checkout()), /the whole commit/)
})

// ---------------------------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------------------------

test('probe: how one signs in, and which way back it takes', async (t) => {
  const at = () => `http://127.0.0.1:${(hub.address() as AddressInfo).port}`
  const hub = http.createServer(async (req, res) => {
    const say = (status: number, body: unknown, headers = {}) => void res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body))
    if (req.url === '/mcp') return say(401, {}, { 'WWW-Authenticate': 'Bearer' })
    if (req.url === '/.well-known/oauth-protected-resource/mcp') return say(200, { resource: `${at()}/mcp`, authorization_servers: [at()], scopes_supported: ['read'] })
    if (req.url === '/.well-known/oauth-authorization-server')
      return say(200, {
        issuer: at(),
        authorization_endpoint: `${at()}/a`,
        token_endpoint: `${at()}/t`,
        registration_endpoint: `${at()}/r`,
        device_authorization_endpoint: `${at()}/d`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
      })
    if (req.url !== '/r') return say(404, {})
    let body = ''
    for await (const part of req) body += part
    const { redirect_uris } = JSON.parse(body)
    if (redirect_uris[0].startsWith('https')) say(400, { error: 'invalid_redirect_uri', error_description: 'Only localhost.' })
    else say(201, { client_id: 'x', redirect_uris })
  })
  await new Promise<void>((ok) => hub.listen(0, '127.0.0.1', ok))
  t.after(() => hub.close())
  const [, signIn, code, here, elsewhere] = await probe(`${at()}/mcp`)
  assert.match(signIn, /^One signs in at http:.*, for read\.$/)
  assert.equal(code, 'It signs in with a code, too.')
  assert.equal(here, 'It takes http://localhost:7420.')
  assert.match(elsewhere, /^It refuses \(Only localhost\.\) https:/)
})
