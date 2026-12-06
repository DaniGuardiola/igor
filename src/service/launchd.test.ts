import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

// before anything reads the config: never the person's own login items
const user = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-user-'))
process.env.HOME = user
const { buildPlist, definition, folderOf, forget, LABEL, labelFor, files, parseJob, save, saved } = await import('./launchd')
const { paths, updateSettings } = await import('../server/config')
const { lastingBun, serverCommand } = await import('./install')

const agents = path.join(user, 'Library/LaunchAgents')
const job = {
  argv: ['/Applications/igor & co.app/bun', '/x/main.mjs'],
  cwd: '/Users/me',
  env: { IGOR_SERVICE: '1', IGOR_RESOURCES: '/Applications/igor & co.app/Contents/Resources/igor' },
  label: 'boo.igor.server',
  log: '/Users/me/.igor/logs/igor.log',
  background: false,
  bundleId: 'boo.igor.app',
}

test('only the usual home gets the usual label: a test or a second igor never meets the real one', () => {
  assert.equal(labelFor('/Users/me/.igor', '/Users/me'), 'boo.igor.server')
  assert.match(labelFor('/tmp/x', '/Users/me'), /^boo\.igor\.server\.[0-9a-f]{8}$/)
  assert.notEqual(labelFor('/tmp/x', '/Users/me'), labelFor('/tmp/y', '/Users/me'))
  // $HOME may say something else, the account doesn't
  assert.notEqual(labelFor('/tmp/me/.igor', '/Users/me'), 'boo.igor.server')
  assert.notEqual(LABEL, 'boo.igor.server')
})

test('an igor started with another HOME has its own job, and the job keeps that HOME', { skip: process.platform !== 'darwin' }, () => {
  const { IGOR_HOME: _, ...env } = process.env
  const print = `const m = await import(${JSON.stringify(path.resolve(import.meta.dirname, 'launchd.ts'))}); console.log(m.LABEL + '\\n' + m.definition('gui/1'))`
  const out = execFileSync(process.execPath, ['-e', print], { encoding: 'utf8', env: { ...env, HOME: user } })
  assert.match(out, /^boo\.igor\.server\.[0-9a-f]{8}\n/)
  assert.ok(out.includes(`<key>HOME</key><string>${user}</string>`), out)
})

test('the job: starts at once, again after a crash but not after a stop, and shows as igor in Login Items', () => {
  const plist = buildPlist(job)
  assert.match(plist, /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key><false\/>/)
  assert.match(plist, /<key>RunAtLoad<\/key><true\/>/)
  assert.match(plist, /<key>AssociatedBundleIdentifiers<\/key><string>boo\.igor\.app<\/string>/)
  assert.match(plist, /<string>\/Applications\/igor &amp; co\.app\/bun<\/string>/)
  assert.doesNotMatch(plist, /LimitLoadToSessionType/)
  // over SSH with nobody logged in at the screen
  assert.match(buildPlist({ ...job, background: true, bundleId: null }), /<key>LimitLoadToSessionType<\/key><string>Background<\/string>/)
  assert.equal(folderOf(plist), '/Applications/igor & co.app/Contents/Resources/igor')
  assert.equal(folderOf(buildPlist({ ...job, env: {}, cwd: '/src/igor' })), '/src/igor')
})

test('macOS can read it', { skip: process.platform !== 'darwin' }, () => {
  const file = path.join(user, 'x.plist')
  fs.writeFileSync(file, buildPlist(job))
  assert.match(execFileSync('/usr/bin/plutil', ['-lint', file], { encoding: 'utf8' }), /OK/)
})

test('start at login is where the job is kept, and nothing else', { skip: process.platform !== 'darwin' }, () => {
  fs.mkdirSync(paths.home, { recursive: true })
  const text = definition()
  assert.match(text, new RegExp(`<key>IGOR_SERVICE</key><string>1</string>`))
  assert.match(text, new RegExp(`<key>HOME</key><string>${user}</string>`), 'a home of its own goes along')
  save(text)
  assert.deepEqual(fs.readdirSync(agents), [`${LABEL}.plist`])
  updateSettings({ startAtLogin: false })
  save()
  assert.deepEqual(fs.readdirSync(agents), [])
  assert.equal(saved(), text)
  assert.deepEqual(files(), [path.join(paths.home, `${LABEL}.plist`)])
  updateSettings({ startAtLogin: true })
  save()
  assert.equal(saved(), text)
  forget()
  assert.deepEqual(files(), [])
})

test("reading launchd's words", () => {
  const print = (lines: string[]) => `gui/501/boo.igor.server = {\n\tactive count = 1\n${lines.map((l) => `\t${l}\n`).join('')}\tspawn type = interactive (4)\n\tenvironment = {\n\t\tpid = 9\n\t}\n}\n`
  assert.deepEqual(parseJob('gui/501', print(['state = running', 'pid = 123', 'last exit code = (never exited)'])), { domain: 'gui/501', pid: 123, lastFailure: null })
  assert.deepEqual(parseJob('gui/501', print(['state = not running', 'last exit code = 0'])), { domain: 'gui/501', pid: null, lastFailure: null })
  assert.equal(parseJob('gui/501', print(['last exit code = 75: EX_TEMPFAIL'])).lastFailure, 'code 75: EX_TEMPFAIL')
  assert.equal(parseJob('gui/501', print(['last terminating signal = Killed: 9'])).lastFailure, 'Killed: 9')
})

test("Homebrew's Bun keeps working after brew upgrade; others stay as they are", () => {
  assert.equal(lastingBun('/opt/homebrew/Cellar/bun/1.4.5/bin/bun'), '/opt/homebrew/opt/bun/bin/bun')
  assert.equal(lastingBun('/Users/me/.bun/bin/bun'), '/Users/me/.bun/bin/bun')
})

test('Bun reads nothing in the folder it starts in', () => {
  const { argv, env } = serverCommand()
  assert.deepEqual(argv.slice(1, -1), ['--config=/dev/null', '--no-env-file', '--no-install'])
  assert.ok(env.BUN_INSTALL_CACHE_DIR.startsWith(paths.home) && env.BUN_RUNTIME_TRANSPILER_CACHE_PATH.startsWith(paths.home))
})
