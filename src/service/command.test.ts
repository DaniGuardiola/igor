import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

// an app, in folders of the test's own
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-command-'))
const app = path.join(dir, 'Applications/igor.app/Contents/Resources/igor')
fs.mkdirSync(path.join(app, 'bin'), { recursive: true })
fs.writeFileSync(path.join(app, 'bin/igor'), '')
Object.assign(process.env, { HOME: dir, IGOR_APP: '1', IGOR_RESOURCES: app, SHELL: '/bin/sh' })
const { commandLinks, commandStatus, linkCommand, repairLinks } = await import('./command')

const [first, second, own] = ['first', 'second', '.local/bin'].map((d) => path.join(dir, d))
const folders = [first, second, own]
const link = (d: string) => path.join(d, 'igor')

test('it goes where terminals look, when the person may write there, else into their own folder', () => {
  assert.deepEqual(commandStatus(folders), { path: null, target: link(own), pathHint: `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zprofile` })
  fs.mkdirSync(second)
  assert.deepEqual(commandStatus(folders), { path: null, target: link(second), pathHint: null })
  assert.deepEqual(linkCommand(folders), { path: link(second), target: link(second), pathHint: null })
  assert.equal(fs.readlinkSync(link(second)), path.join(app, 'bin/igor'))
  assert.equal(commandStatus(folders)?.path, link(second))
  linkCommand(folders) // again changes nothing
  assert.deepEqual(commandLinks(folders), [link(second)])
})

test("somebody else's igor is left alone", () => {
  fs.mkdirSync(first)
  fs.rmSync(link(second))
  fs.writeFileSync(link(first), '#!/bin/sh\n')
  assert.deepEqual(commandLinks(folders), [])
  assert.throws(() => linkCommand(folders), /already another program called igor/)
  assert.equal(fs.readFileSync(link(first), 'utf8'), '#!/bin/sh\n')
  fs.rmSync(link(first))
})

test('a link to where the app was leads to where it is', () => {
  fs.symlinkSync(path.join(dir, 'Downloads/igor.app/Contents/Resources/igor/bin/igor'), link(first))
  fs.symlinkSync('/nowhere/igor', link(second))
  assert.equal(commandStatus(folders)?.path, null, 'one that leads nowhere is no command')
  repairLinks(folders)
  assert.equal(fs.readlinkSync(link(first)), path.join(app, 'bin/igor'))
  assert.equal(fs.readlinkSync(link(second)), '/nowhere/igor')
})
