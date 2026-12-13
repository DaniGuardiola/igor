import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { paths, rereadSettings, settings, settingsProblem, updateSettings } from './config'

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
