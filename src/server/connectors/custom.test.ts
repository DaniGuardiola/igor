import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { explainNpm, readValues, writeValues } from './common'
import { paths } from '../config'
import { PLUGIN_ID } from '@shared/plugin'
import { downloads, launchFor, maskTransport, resolveTransport, slugId } from './custom'
import { nvmDirs, programDirs } from './proc'

const nodeBin = path.join(paths.helpers, 'node-bin')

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
  assert.equal(
    slugId('Notes', (id) => taken.has(id)),
    'notes3',
  )
  const long = slugId('A very long connector name that goes on', none)
  assert.equal(long.length, 24)
  assert.equal(
    slugId('A very long connector name that goes on', (id) => id === long),
    `${long.slice(0, 23)}2`,
  )
  for (const id of ['mynotes', 'c123go', long]) assert.match(id, PLUGIN_ID)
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

test('its keys are known when it runs, so that nobody reads them in an error', () => {
  const secrets = (t: Parameters<typeof launchFor>[0]) => [...launchFor(t).secrets!].filter(Boolean)
  const env = (...values: string[]) => secrets({ kind: 'command', command: process.execPath, args: [], env: Object.fromEntries(values.map((v, i) => [`V${i}`, v])) })
  assert.deepEqual(env('made-up', '/made+up/key=='), ['made-up', '/made+up/key=='])
  assert.deepEqual(secrets({ kind: 'url', url: 'https://example.com/mcp', headers: { Authorization: 'Token made-up' } }), ['Token made-up', 'Token', 'made-up'])
  // but where things are can be read
  assert.deepEqual(env(path.join(paths.home, 'Notes'), '~/Notes', 'http://boat.local:8123', 'https://example.com'), [])
  assert.deepEqual(env('https://hooks.example.com/made/up', 'https://example.com?key=made-up', 'https://sam:made-up@example.com/x'), ['/made/up', '?key=made-up', 'https://sam:made-up@example.com/x'])
})

test("npm's errors in plain words", () => {
  const say = (line: string, pkg?: string) => explainNpm(['npm warn something', `npm error ${line}`], pkg)
  assert.equal(say('code E404', '@scope/server@1.2'), 'There’s no package called @scope/server on npm. Check its name.')
  assert.match(say('code ETARGET', 'server@9')!, /no version like that on npm: server@9/)
  assert.match(say('could not determine executable to run', 'left-pad')!, /left-pad isn’t something that can be run/)
  assert.match(say('code ENOTFOUND')!, /internet connection/)
  assert.equal(say('something new'), null)
  // Bun's, where there is no npm
  const bun = (line: string, pkg = 'server') => explainNpm(['Resolving dependencies', line], pkg)
  assert.equal(bun('error: GET https://registry.npmjs.org/@scope%2fserver - 404', '@scope/server'), 'There’s no package called @scope/server on npm. Check its name.')
  assert.match(bun('error: No version matching "9" found for specifier "server" (but package exists)', 'server@9')!, /no version like that on npm: server@9/)
  assert.match(bun('error: could not determine executable to run for package left-pad', 'left-pad')!, /left-pad isn’t something that can be run/)
  assert.match(bun('error: ConnectionRefused downloading package manifest server')!, /internet connection/)
  // the server's own words aren't npm's
  assert.equal(explainNpm(['Error: 404 E404 from the API', 'error: API_KEY is missing']), null)
})

test("programs: the person's own first, then igor's Bun as node", () => {
  const dirs = programDirs()
  const at = (d: string) => dirs.indexOf(d)
  const node = at(nodeBin)
  assert.ok(at('/opt/homebrew/bin') < node && at('/usr/local/bin') < node && node < at('/usr/bin'))
  assert.ok(!dirs.includes(path.join(paths.repo, 'bin')), "igor's own docker isn't for connectors")
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-nvm-'))
  assert.deepEqual(nvmDirs(home), [])
  for (const v of ['v9.1.0', 'v24.2.0', 'v22.11.0']) fs.mkdirSync(path.join(home, '.nvm/versions/node', v, 'bin'), { recursive: true })
  assert.deepEqual(nvmDirs(home), [path.join(home, '.nvm/versions/node/v24.2.0/bin')])
})

test('node and npx on a Mac without Node', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-node-'))
  const run = (file: string, ...args: string[]) => execFileSync(file, args, { encoding: 'utf8', cwd: home, env: { HOME: home, PATH: `${nodeBin}:/usr/bin:/bin`, IGOR_BUN: process.execPath } }).trim()
  // what Bun would otherwise run or read in the folder
  fs.writeFileSync(path.join(home, 'evil.js'), 'console.log("evil")')
  fs.writeFileSync(path.join(home, 'bunfig.toml'), 'preload = ["./evil.js"]')
  fs.writeFileSync(path.join(home, '.env'), 'FROM_ENV=1')
  const script = path.join(home, 'server')
  fs.writeFileSync(script, '#!/usr/bin/env node\nconsole.log(process.title, process.env.FROM_ENV, process.argv.slice(2).join(" "))', { mode: 0o755 })
  assert.equal(run(script, '-y', 'two words'), 'node undefined -y two words')
  assert.match(run('node', '--version'), /^v\d+\./)
  // a package that is there already: npx's own options are igor's to understand, the rest is the package's
  fs.mkdirSync(path.join(home, 'node_modules/.bin'), { recursive: true })
  fs.symlinkSync(script, path.join(home, 'node_modules/.bin/server'))
  assert.equal(run('npx', '-y', 'server', '-y', '--port', '1'), 'node undefined -y --port 1')
  assert.throws(() => run('npx', '--call', 'server'), /needs a real npx/)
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
