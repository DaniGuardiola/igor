import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { deleteMemory, listMemory, MemoryPathError, readMemory, removeLines, replaceSection, resolveMemoryPath, searchMemory, writeMemory } from './memory'
import { paths } from './config'

const root = paths.home
const agent = { slug: 'juniper' }

test('accepts only shared/ and agents/<slug>/memory/ markdown paths', () => {
  assert.equal(resolveMemoryPath('shared/USER.md').scope, 'shared')
  assert.equal(resolveMemoryPath('shared/memory/key-facts.md').rel, 'shared/memory/key-facts.md')
  const a = resolveMemoryPath('agents/juniper/memory/travel.md')
  assert.equal(a.scope, 'agent')
  assert.equal(a.slug, 'juniper')
  assert.equal(resolveMemoryPath('./shared//USER.md').rel, 'shared/USER.md')
  for (const bad of [
    '../etc/passwd.md',
    'shared/../../x.md',
    '/etc/hosts.md',
    'agents/juniper/AGENTS.md',
    'agents/juniper/memory/../../../secrets/x.md',
    'secrets/groq-key.md',
    'shared/USER.txt',
    'shared/a\0b.md',
    'shared\\x.md',
    'shared/.hidden.md',
    '',
  ]) {
    assert.throws(() => resolveMemoryPath(bad), MemoryPathError, bad)
  }
})

test('refuses links that lead out of the shared folders, also to somewhere else in igor’s home', () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'igor-out-'))
  fs.mkdirSync(path.join(root, 'agents', 'evil'), { recursive: true })
  fs.symlinkSync(outside, path.join(root, 'agents', 'evil', 'memory'))
  assert.throws(() => writeMemory('agents/evil/memory/x.md', 'hi'), MemoryPathError)
  assert.equal(fs.readdirSync(outside).length, 0)

  fs.mkdirSync(paths.secrets, { recursive: true })
  fs.mkdirSync(path.join(root, 'shared', 'memory'), { recursive: true })
  fs.writeFileSync(path.join(paths.secrets, 'made-up.md'), 'a made-up secret')
  fs.symlinkSync(path.join(paths.secrets, 'made-up.md'), path.join(root, 'shared', 'memory', 'one.md'))
  fs.symlinkSync(paths.secrets, path.join(root, 'shared', 'all'))
  fs.symlinkSync(path.join(paths.secrets, 'not-there.md'), path.join(root, 'shared', 'memory', 'new.md'))
  fs.mkdirSync(path.join(root, 'agents', 'linked'))
  fs.symlinkSync(paths.secrets, path.join(root, 'agents', 'linked', 'memory'))
  for (const note of ['shared/memory/one.md', 'shared/all/made-up.md', 'shared/memory/new.md', 'agents/linked/memory/made-up.md']) {
    assert.throws(() => readMemory(note), MemoryPathError, note)
    assert.throws(() => writeMemory(note, 'hi'), MemoryPathError, note)
  }
  for (const note of ['shared/all/made-up.md', 'agents/linked/memory/made-up.md']) assert.throws(() => deleteMemory(note), MemoryPathError, note)
  for (const note of ['one.md', 'new.md']) deleteMemory(`shared/memory/${note}`)
  assert.deepEqual(fs.readdirSync(path.join(root, 'shared', 'memory')), [])
  assert.deepEqual(listMemory({ slug: 'linked' }), [])
  assert.deepEqual(fs.readdirSync(paths.secrets), ['made-up.md'])

  // one that stays in them is fine, and the note it leads to isn't changed through it
  writeMemory('shared/memory/real.md', 'Likes tea.')
  for (const name of ['alias.md', 'other.md']) fs.symlinkSync('real.md', path.join(root, 'shared', 'memory', name))
  assert.equal(readMemory('shared/memory/alias.md'), 'Likes tea.\n')
  deleteMemory('shared/memory/alias.md')
  writeMemory('shared/memory/other.md', 'Likes coffee.')
  assert.deepEqual(
    listMemory(null).map((f) => [f.path, readMemory(f.path)]),
    [
      ['shared/memory/other.md', 'Likes coffee.\n'],
      ['shared/memory/real.md', 'Likes tea.\n'],
    ],
  )
  for (const gone of ['shared', 'agents']) fs.rmSync(path.join(root, gone), { recursive: true })
})

test('write, read, list and delete', () => {
  writeMemory('shared/USER.md', '# About Sam\nLives in Lisbon.')
  writeMemory('agents/juniper/memory/travel.md', '# Travel\n\nPrefers window seats.\n')
  writeMemory('agents/other/memory/secret.md', 'not for juniper')
  assert.equal(readMemory('shared/USER.md'), '# About Sam\nLives in Lisbon.\n')
  const list = listMemory(agent)
  assert.deepEqual(
    list.map((f) => [f.path, f.scope, f.title]),
    [
      ['shared/USER.md', 'shared', 'About Sam'],
      ['agents/juniper/memory/travel.md', 'agent', 'Travel'],
    ],
  )
  deleteMemory('agents/juniper/memory/travel.md')
  assert.throws(() => readMemory('agents/juniper/memory/travel.md'), MemoryPathError)
})

test('replaceSection replaces one section or appends it', () => {
  const doc = '# Notes\n\n## Flights\nold flight\n\n## Hotels\nhotel a\n'
  const out = replaceSection(doc, 'Flights', 'new flight')
  assert.equal(out, '# Notes\n\n## Flights\n\nnew flight\n\n## Hotels\nhotel a\n')
  const added = replaceSection(doc, 'Trains', 'night train')
  assert.match(added, /## Hotels\nhotel a\n\n## Trains\n\nnight train\n$/)
  assert.equal(replaceSection('', 'A', 'x'), '## A\n\nx\n')
})

test('removeLines removes matching lines, case-insensitive', () => {
  const r = removeLines('a: keep\nPhone: 123\nb: keep\nphone: 456', 'PHONE')
  assert.equal(r.doc, 'a: keep\nb: keep')
  assert.equal(r.removed, 2)
  assert.equal(removeLines('x', '  ').removed, 0)
})

test('searchMemory finds lines by terms', () => {
  writeMemory('agents/juniper/memory/people.md', '# People\n\n## Ana\nAna phone +1 555 0100\nLikes sushi at Café Kiku\n')
  const hits = searchMemory(agent, 'ana phone')
  assert.equal(hits[0].path, 'agents/juniper/memory/people.md')
  assert.match(hits[0].line, /\+1 555 0100/)
  assert.match(searchMemory(agent, 'cafe')[0].line, /Café Kiku/)
  assert.match(searchMemory(agent, 'CAFÉ')[0].line, /Café Kiku/)
  assert.deepEqual(searchMemory(agent, 'x'), [])
})
