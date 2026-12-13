import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { openPack, packFolder, writePack } from './pack'
import { folder, ICON, pack, tempDir, tides } from './testkit'

const server = { hosts: undefined, server: { url: 'https://mcp.example.com/mcp' } }

test('the same folder is always the same bytes, with its names sorted and without its tests', () => {
  const files = { 'lib/b.ts': 'export const b = 1\n', 'a.ts': 'export const a = 1\n', 'README.md': '# Tides\n' }
  const one = packFolder(folder({}, files))
  const other = folder({}, Object.fromEntries(Object.entries(files).reverse()))
  fs.writeFileSync(path.join(other, 'index.test.ts'), 'anything')
  fs.writeFileSync(path.join(other, '.DS_Store'), Buffer.from([0, 255]))
  assert.deepEqual(packFolder(other), one)
  assert.deepEqual(Object.keys(JSON.parse(one.bytes).files), ['LICENSE', 'README.md', 'a.ts', 'icon.svg', 'igor.json', 'index.ts', 'lib/b.ts'])
  assert.equal(one.sha256, createHash('sha256').update(one.bytes).digest('hex'))
  assert.notEqual(pack({ version: '1.0.1' }).sha256, one.sha256)
})

test('emoji and other scripts are text', () => void pack({}, { 'README.md': '\u2764\ufe0f \u{1f468}\u200d\u{1f469}\u200d\u{1f467} \u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645\n' }))

test('packed, opened and written, it is the folder again, for nobody else on this Mac', () => {
  const dir = folder({}, { 'lib/b.ts': 'export const b = "é"\n' })
  const p = packFolder(dir)
  const to = path.join(tempDir(), 'plugin')
  writePack(openPack(p.bytes, p.sha256), to)
  assert.deepEqual(packFolder(to), p)
  assert.equal(fs.statSync(path.join(to, 'lib')).mode & 0o777, 0o700)
  assert.equal(fs.statSync(path.join(to, 'lib/b.ts')).mode & 0o777, 0o600)
  assert.throws(() => writePack(p, to), /EEXIST/, 'never on top of another')
})

test('each kind has what it needs, and nothing it does not say', () => {
  pack(server, { 'index.ts': null })
  pack({ hosts: undefined, tools: {} }, { 'index.ts': null, 'skills/tides/SKILL.md': 'Read it.' })
  const bad: [RegExp, Parameters<typeof folder>][] = [
    [/no index\.ts/, [{}, { 'index.ts': null }]],
    [/has code, but/, [server]],
    [/no skills/, [{ hosts: undefined }, { 'index.ts': null }]],
    [/only comes with igor/, [{ hosts: undefined, builtin: true }]],
    [/no icon\.svg/, [{}, { 'icon.svg': null }]],
    [/no igor\.json/, [{}, { 'igor.json': null }]],
    [/^igor\.json: tools\.high_tide: /, [{ tools: { high_tide: 'dangerous' } }]],
  ]
  for (const [why, args] of bad) assert.throws(() => packFolder(folder(...args)), { message: why })
})

test('what can not be in a folder', () => {
  const bad: [RegExp, Parameters<typeof folder>[1]][] = [
    [/^package\.json can't/, { 'package.json': '{}' }],
    [/^\.npmrc can't/, { '.npmrc': '' }],
    [/^lib\/\.x\.ts can't/, { 'lib/.x.ts': '' }],
    [/^skills\/a\/run\.ts can't/, { 'skills/a/run.ts': '' }],
    [/^a\/b\/c\/d\/e\/f\.ts can't/, { 'a/b/c/d/e/f.ts': '' }],
    [/^a b\.ts can't/, { 'a b.ts': '' }],
    [/^icon\.svg isn't text/, { 'icon.svg': Buffer.from([0x89, 0x50, 0xff]) }],
    [/Windows/, { 'README.md': 'a\r\nb' }],
    [/can't be seen/, { 'index.ts': `const admin = false /*${String.fromCodePoint(0x202e)} */` }],
    [/can't be seen/, { 'README.md': 'a\0b' }],
    // zero width, a tag that only a model reads, a variation selector, a letter that looks like nothing
    ...[0x200b, 0xfeff, 0xe0041, 0xe0100, 0xfe01, 0x3164].map((c): [RegExp, Parameters<typeof folder>[1]] => [/can't be seen/, { 'README.md': `a${String.fromCodePoint(c)}b` }]),
    [/^README\.md is too big/, { 'README.md': 'x'.repeat(500_000) }],
    [/bigger than 400 KB/, { 'README.md': 'x'.repeat(390_000), 'a.ts': 'x'.repeat(20_000) }],
    [/more than 60/, Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`a${i}.ts`, '']))],
  ]
  for (const [why, files] of bad) assert.throws(() => packFolder(folder({}, files)), { message: why })

  const linked = folder()
  fs.symlinkSync('/etc/hosts', path.join(linked, 'hosts.ts'))
  assert.throws(() => packFolder(linked), /hosts\.ts is a link/)
  const toFolder = folder()
  fs.symlinkSync('/etc', path.join(toFolder, 'lib'))
  assert.throws(() => packFolder(toFolder), /lib is a link/)
  // what git leaves of a submodule
  const submodule = folder()
  fs.mkdirSync(path.join(submodule, 'lib'))
  assert.throws(() => packFolder(submodule), /lib is empty/)
})

test('a pack somebody made by hand can not write anywhere else, or be another one', () => {
  const made = (files: unknown) => {
    const bytes = JSON.stringify({ files })
    return () => openPack(bytes, createHash('sha256').update(bytes).digest('hex'))
  }
  const good = { 'igor.json': JSON.stringify(tides), 'icon.svg': ICON, 'index.ts': '' }
  made(good)()
  for (const name of ['../x.ts', 'a/../../x.ts', '/tmp/x.ts', './x.ts', 'installed.json', '.x.ts', 'a\\x.ts', 'index.test.ts', 'x.ts\n'])
    assert.throws(made({ ...good, [name]: '' }), /can't be part of a plugin/, name)
  assert.throws(made({ ...good, 'INDEX.ts': '' }), /same name/)
  assert.throws(made({ ...good, 'a.ts': 1 }), /isn’t a plugin/)
  assert.throws(made(null), /isn’t a plugin/)
  assert.throws(made({ ...good, 'igor.json': JSON.stringify({ ...tides, hosts: undefined, builtin: true }) }), /only comes with igor/)

  const p = pack()
  assert.throws(() => openPack(p.bytes + ' ', p.sha256), /isn’t what was approved/)
})
