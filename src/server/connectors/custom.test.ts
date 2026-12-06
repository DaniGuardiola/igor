import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { explainNpm, readValues, writeValues } from './common'
import { paths } from '../config'
import { downloads, ID_RE, maskTransport, resolveTransport, slugId } from './custom'
import { programDirs } from './proc'
import { toolLabel, toolName } from './connectors'

test('custom connector ids: short slugs, never a built-in, reserved word or taken id', () => {
  const none = () => false
  assert.equal(slugId('My Notes', none), 'mynotes')
  assert.equal(slugId('Ünïcödé Tools!', none), 'unicodetools')
  assert.equal(slugId('123 go', none), 'c123go')
  assert.equal(slugId('!!!', none), 'custom')
  assert.equal(slugId('Mail', none), 'mail2', 'built-in id')
  assert.equal(slugId('igor', none), 'igor2', 'reserved origin')
  assert.equal(slugId('Computer', none), 'computer2')
  assert.equal(slugId('Send', none), 'send2', 'first word of send_to_user')
  assert.equal(slugId('Test', none), 'test2', 'used by the API')
  const taken = new Set(['notes', 'notes2'])
  assert.equal(slugId('Notes', (id) => taken.has(id)), 'notes3')
  const long = slugId('A very long connector name that goes on', none)
  assert.equal(long.length, 24)
  assert.equal(slugId('A very long connector name that goes on', (id) => id === long), `${long.slice(0, 23)}2`)
  for (const id of ['mynotes', 'c123go', long]) assert.match(id, ID_RE)
  // no "_" in ids: a custom connector's tool names can't look like another connector's
  assert.equal(toolName('mynotes', 'search'), 'mynotes_search')
})

test('transports: nulls keep saved values, missing keys go, masks hide values', () => {
  const saved = resolveTransport({ kind: 'command', command: 'npx', args: ['-y', 'server'], env: { TOKEN: 'secret', OLD: 'x' } }, null)
  const next = resolveTransport({ kind: 'command', command: 'npx', args: ['-y', 'server'], env: { TOKEN: null, NEW: 'y' } }, saved)
  assert.deepEqual(next, { kind: 'command', command: 'npx', args: ['-y', 'server'], env: { TOKEN: 'secret', NEW: 'y' } })
  assert.deepEqual(maskTransport(next), { kind: 'command', command: 'npx', args: ['-y', 'server'], env: { TOKEN: null, NEW: null } })
  // switching kind can't keep values from the other kind
  assert.throws(() => resolveTransport({ kind: 'url', url: 'https://x.example', headers: { TOKEN: null } }, saved), /Enter a value for TOKEN/)
  assert.throws(() => resolveTransport({ kind: 'command', command: 'x', args: [], env: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`K${i}`, 'v'])) }, null), /50/)
  // header names: the same token characters the web form allows
  const h = resolveTransport({ kind: 'url', url: 'https://x.example', headers: { X_Api_Key: 'a', 'x.api-key': 'b' } }, null)
  assert.deepEqual(h.kind === 'url' && Object.keys(h.headers), ['X_Api_Key', 'x.api-key'])
  assert.throws(() => resolveTransport({ kind: 'url', url: 'https://x.example', headers: { 'Bad Header': 'v' } }, null), /header name/)
})

test('a connector from npm: the package is checked, its values stay when the way it runs changes', () => {
  const npm = resolveTransport({ kind: 'npm', package: 'https://www.npmjs.com/package/@scope/server', args: ['--ro'], env: { TOKEN: 'secret' } }, null)
  assert.deepEqual(npm, { kind: 'npm', package: '@scope/server', args: ['--ro'], env: { TOKEN: 'secret' } })
  assert.deepEqual(maskTransport(npm), { ...npm, env: { TOKEN: null } })
  assert.throws(() => resolveTransport({ kind: 'npm', package: '--package=evil', args: [], env: {} }, null), /name of an npm package/)
  const asCommand = resolveTransport({ kind: 'command', command: 'npx', args: ['-y', '@scope/server'], env: { TOKEN: null } }, npm)
  assert.deepEqual(asCommand.kind === 'command' && asCommand.env, { TOKEN: 'secret' })
  assert.deepEqual([downloads(npm), downloads(asCommand), downloads({ kind: 'command', command: '/opt/x/server', args: [], env: {} })], [true, true, false])
})

test("npm's errors in plain words", () => {
  const say = (line: string, pkg?: string) => explainNpm(['npm warn something', `npm error ${line}`], pkg)
  assert.equal(say('code E404', '@scope/server@1.2'), "There's no package called @scope/server on npm. Check its name.")
  assert.match(say('code ETARGET', 'server@9')!, /no version like that on npm: server@9/)
  assert.match(say('could not determine executable to run', 'left-pad')!, /left-pad isn't something that can be run/)
  assert.match(say('code ENOTFOUND')!, /internet connection/)
  assert.equal(say('something new'), null)
  // the server's own words aren't npm's
  assert.equal(explainNpm(['Error: 404 E404 from the API']), null)
})

test('programs: the person\'s own first, then the Node the app brings; from a checkout the one igor runs on', () => {
  const app = programDirs(true)
  const at = (d: string) => app.indexOf(d)
  const node = app.findIndex((d) => d.endsWith('/node-bin'))
  assert.ok(at('/opt/homebrew/bin') < node && at('/usr/local/bin') < node && node < at('/usr/bin'))
  assert.ok(!app.some((d) => d === path.join(paths.repo, 'bin')), "igor's own docker isn't for connectors")
  assert.equal(programDirs(false)[0], path.dirname(process.execPath))
})

test('tool labels read like words', () => {
  assert.equal(toolLabel('list_calendars'), 'List calendars')
  assert.equal(toolLabel('search-chats'), 'Search chats')
  assert.equal(toolLabel('getDocument'), 'Get document')
})

test('writeValues: atomic, private, keeps the rest of config.json', async () => {
  const dir = path.join(paths.connectors, 'unitvalues')
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 })
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ values: { a: '1' }, keep: 42 }))
  writeValues('unitvalues', { a: '2', b: 'x' })
  assert.deepEqual(readValues('unitvalues'), { a: '2', b: 'x' })
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).keep, 42)
  assert.equal(fs.statSync(path.join(dir, 'config.json')).mode & 0o777, 0o600)
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
  assert.deepEqual(fs.readdirSync(dir), ['config.json'], 'no temp files left')
  assert.equal(readValues('nothing-here'), null)
})
