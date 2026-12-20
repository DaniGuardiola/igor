import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { logger, redact, trimLog } from './log'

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

test('redact hides secrets and bearers in error text', () => {
  assert.equal(redact('failed: token=abcdefgh12345678 here', ['abcdefgh12345678']), 'failed: token=[redacted] here')
  assert.equal(redact('Authorization: Bearer 0123456789abcdef'), 'Authorization: Bearer [redacted]')
})

test('an error with no stack still says what it was', () => {
  const lines: string[] = []
  const print = console.log
  console.log = (line: string) => void lines.push(line)
  try {
    logger('push').warn('a notification didn’t get out', Object.assign(new DOMException('The operation timed out.', 'TimeoutError'), { stack: '' }))
  } finally {
    console.log = print
  }
  assert.match(lines[0], /\[push\] a notification didn’t get out TimeoutError: The operation timed out\.$/)
})
