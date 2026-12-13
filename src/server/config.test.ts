import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { ensureHome, paths, rereadSettings, settings, settingsProblem, updateSettings } from './config'

test('igor’s home and its secrets are for its owner’s account alone', () => {
  const own = [paths.home, paths.secrets]
  for (const dir of own) {
    fs.mkdirSync(dir, { recursive: true })
    fs.chmodSync(dir, 0o755)
  }
  ensureHome()
  assert.deepEqual(
    own.map((dir) => fs.statSync(dir).mode & 0o777),
    [0o700, 0o700],
  )
})

test('settings that can’t be read are said to be, and never written over', () => {
  assert.equal(settingsProblem(), null, 'none yet')
  updateSettings({ owner: { name: 'Sam' } })
  updateSettings({ port: 7499 })
  assert.deepEqual(JSON.parse(fs.readFileSync(paths.settings, 'utf8')), { owner: { name: 'Sam' }, port: 7499 })
  assert.deepEqual([settings().owner.name, settingsProblem()], ['Sam', null])
  for (const broken of ['', '{"port": 7499,', 'null']) {
    fs.writeFileSync(paths.settings, broken)
    assert.match(settingsProblem()!, /can’t read its settings/)
    assert.throws(() => updateSettings({ port: 1 }), /can’t read its settings/)
    assert.equal(fs.readFileSync(paths.settings, 'utf8'), broken)
    assert.equal(settings().owner.name, 'Sam', 'the one that runs goes on')
  }
  fs.rmSync(paths.settings)
  rereadSettings()
})
