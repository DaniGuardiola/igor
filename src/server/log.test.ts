import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { trimLog } from './log'

test('a log that has grown too big starts over, for whoever has it open too', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'igor-log-')), 'igor.log')
  // like launchd does
  const fd = fs.openSync(file, 'a')
  fs.writeSync(fd, 'old\n')
  trimLog(file, 100)
  assert.equal(fs.readFileSync(file, 'utf8'), 'old\n')
  trimLog(file, 3)
  fs.writeSync(fd, 'new\n')
  fs.closeSync(fd)
  assert.equal(fs.readFileSync(file, 'utf8'), 'new\n')
  assert.equal(fs.readFileSync(`${file}.1`, 'utf8'), 'old\n')
})
