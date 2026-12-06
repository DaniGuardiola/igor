// node --import tsx --test scripts/service.test.ts
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { buildPlist, isTerminalIgor, LABEL, lastingNode } from './service'

const opts = {
  node: '/Users/me/.local/share/fnm/node-versions/v24.21.0/installation/bin/node',
  repo: '/Users/me/projects/igor & co',
  home: '/Users/me',
  log: '/Users/me/.igor/logs/server.log',
}

test('plist runs main.ts with tsx from the checkout, kept alive, logging to server.log', () => {
  const plist = buildPlist(opts)
  assert.match(plist, new RegExp(`<key>Label</key><string>${LABEL.replace(/\./g, '\\.')}</string>`))
  assert.match(plist, /<string>--import<\/string>\s*<string>tsx<\/string>\s*<string>\/Users\/me\/projects\/igor &amp; co\/src\/server\/main\.ts<\/string>/)
  assert.match(plist, /<key>WorkingDirectory<\/key><string>\/Users\/me\/projects\/igor &amp; co<\/string>/)
  assert.match(plist, /<key>KeepAlive<\/key><true\/>/)
  assert.match(plist, /<key>RunAtLoad<\/key><true\/>/)
  assert.match(plist, /<key>ThrottleInterval<\/key><integer>10<\/integer>/)
  assert.match(plist, /<key>ExitTimeOut<\/key><integer>30<\/integer>/)
  assert.match(plist, /<key>StandardErrorPath<\/key><string>\/Users\/me\/\.igor\/logs\/server\.log<\/string>/)
  assert.match(plist, /<key>PATH<\/key><string>\/Users\/me\/\.local\/share\/fnm\/node-versions\/v24\.21\.0\/installation\/bin:\/Users\/me\/\.local\/bin:\/opt\/homebrew\/bin:/)
  assert.doesNotMatch(plist, /IGOR_HOME/)
  assert.match(buildPlist({ ...opts, igorHome: '/tmp/x' }), /<key>IGOR_HOME<\/key><string>\/tmp\/x<\/string>/)
})

test("Homebrew's Node keeps working after brew upgrade; others stay as they are", () => {
  assert.equal(lastingNode('/opt/homebrew/Cellar/node/26.11.1/bin/node'), '/opt/homebrew/opt/node/bin/node')
  assert.equal(lastingNode('/usr/local/Cellar/node@24/24.21.0_1/bin/node'), '/usr/local/opt/node@24/bin/node')
  assert.equal(lastingNode(opts.node), opts.node)
})

test('plist is valid for launchd', { skip: process.platform !== 'darwin' }, () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'igor-plist-')), 'x.plist')
  fs.writeFileSync(file, buildPlist(opts))
  assert.match(execFileSync('plutil', ['-lint', file], { encoding: 'utf8' }), /OK/)
  fs.rmSync(path.dirname(file), { recursive: true })
})

test('install takes over from `pnpm start`, not from `pnpm dev` or anything else', () => {
  const child = '/opt/homebrew/bin/node --import file:///x/igor/node_modules/tsx/dist/loader.mjs src/server/main.ts'
  assert.equal(isTerminalIgor(child, 'node /x/igor/node_modules/tsx/dist/cli.mjs src/server/main.ts'), true)
  assert.equal(isTerminalIgor('/opt/homebrew/bin/node --import tsx /x/igor/src/server/main.ts', '/sbin/launchd'), true)
  assert.equal(isTerminalIgor(child, 'node /x/igor/node_modules/tsx/dist/cli.mjs watch src/server/main.ts'), false)
  assert.equal(isTerminalIgor('node /x/other/server.js', '-zsh'), false)
})
