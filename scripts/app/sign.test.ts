import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { entitlementsFile, isMachO, signingOrder } from './sign'

test('tells Mach-O files from others, Java classes included', () => {
  assert.ok(isMachO(Buffer.from('cffaedfe0c000001', 'hex')))
  assert.ok(isMachO(Buffer.from('cafebabe00000002', 'hex')))
  assert.ok(!isMachO(Buffer.from('cafebabe00000034', 'hex')))
  assert.ok(!isMachO(Buffer.from('#!/bin/s')))
  assert.ok(!isMachO(Buffer.from('cffa', 'hex')))
})

test('only the app, its Node and its Lima get entitlements of their own', () => {
  const main = '/a/igor.app/Contents/MacOS/igor'
  const igor = '/a/igor.app/Contents/Resources/igor'
  assert.equal(entitlementsFile(main, main), 'app.entitlements')
  assert.equal(entitlementsFile(`${igor}/bin/node`, main), 'node.entitlements')
  assert.equal(entitlementsFile(`${igor}/bin/limactl`, main), 'limactl.entitlements')
  assert.equal(entitlementsFile(`${igor}/bin/docker`, main), null)
  assert.equal(entitlementsFile(`${igor}/lib/node_modules/x/node`, main), null)
})

test('signs from the inside out, each thing once', { skip: process.platform !== 'darwin' && 'macOS only' }, (t) => {
  const app = path.join(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'igor-sign-')), 'igor.app')
  t.after(() => fs.rmSync(path.dirname(app), { recursive: true }))
  const put = (file: string, name?: string) => {
    fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true })
    if (name) execFileSync('plutil', ['-create', 'xml1', path.join(app, file)])
    if (name) execFileSync('plutil', ['-insert', 'CFBundleExecutable', '-string', name, path.join(app, file)])
    else fs.writeFileSync(path.join(app, file), Buffer.from('cffaedfe0c000001', 'hex'))
  }
  const framework = 'Contents/Frameworks/S.framework'
  put('Contents/Info.plist', 'igor')
  put('Contents/MacOS/igor')
  put('Contents/Resources/igor/bin/node')
  put('Contents/Resources/igor/node_modules/not.app/addon.node')
  put(`${framework}/Versions/B/Resources/Info.plist`, 'S')
  put(`${framework}/Versions/B/S`)
  put(`${framework}/Versions/B/helper`)
  put(`${framework}/Versions/B/U.app/Contents/Info.plist`, 'U')
  put(`${framework}/Versions/B/U.app/Contents/MacOS/U`)
  for (const [to, from] of [['B', 'Versions/Current'], ['Versions/Current/S', 'S'], ['Versions/Current/Resources', 'Resources'], ['Versions/Current/U.app', 'U.app']])
    fs.symlinkSync(to!, path.join(app, framework, from!))
  const order = signingOrder(app).map((p) => path.relative(app, p))
  assert.deepEqual([...order.slice(0, 3)].sort(), [`${framework}/Versions/B/helper`, 'Contents/Resources/igor/bin/node', 'Contents/Resources/igor/node_modules/not.app/addon.node'].sort())
  assert.deepEqual(order.slice(3), [`${framework}/Versions/B/U.app`, framework, ''])
})

