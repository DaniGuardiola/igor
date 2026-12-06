import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allowed, notices, packageDir, type Licence } from './licences'

test('which package a bundled file is from', () => {
  assert.equal(packageDir('/r/node_modules/.pnpm/zod@4.0.0/node_modules/zod/index.js'), '/r/node_modules/.pnpm/zod@4.0.0/node_modules/zod')
  assert.equal(packageDir('/r/node_modules/@scope/name/dist/a.js'), '/r/node_modules/@scope/name')
  assert.equal(packageDir('/r/src/server/main.ts'), null)
})

test('nothing GNU goes into the app, unless another licence can be chosen', () => {
  for (const ok of ['MIT', 'Apache-2.0', '(MIT OR GPL-3.0)', 'BSD-3-Clause AND MIT']) assert.ok(allowed(ok), ok)
  for (const no of ['GPL-3.0-only', 'LGPL-2.1', 'AGPL-3.0', '(MIT AND GPL-2.0)', 'UNLICENSED', 'SEE LICENSE IN x', '']) assert.ok(!allowed(no), no)
})

test('the notices: packages with the same text share it; one that may not be included stops the build', () => {
  const p = (name: string, license = 'MIT', text = 'the text'): Licence => ({ name, license, text })
  const out = notices([p('a 1.0.0'), p('b 2.0.0')], [p('Node.js 24')], 'go things\n')
  assert.equal(out.split('the text').length, 3)
  assert.match(out, /a 1\.0\.0 \(MIT\)\nb 2\.0\.0 \(MIT\)\n\nthe text/)
  assert.throws(() => notices([p('evil 1.0.0', 'GPL-3.0')], [], ''), /can't include: evil 1\.0\.0 \(GPL-3\.0\)/)
})
