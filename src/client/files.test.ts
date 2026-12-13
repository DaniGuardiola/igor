import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lookOf, pictureFrom, rowsOf } from './files'

test('how a file is shown comes from its kind, and its name when that says nothing', () => {
  const cases: [string, string, string | null][] = [
    ['a.png', 'image/png', 'picture'],
    ['a.heic', 'image/heic', null],
    ['a.pdf', 'application/pdf', 'pdf'],
    ['a.md', 'text/plain', 'markdown'],
    ['a.md', 'application/octet-stream', 'markdown'],
    ['a.csv', 'text/csv', 'table'],
    ['a.html', 'text/html', 'page'],
    ['a.json', 'application/json', 'text'],
    ['notes', 'text/plain', 'text'],
    ['a.zip', 'application/zip', null],
  ]
  for (const [name, mime, look] of cases) assert.equal(lookOf({ name, mime }), look, name)
})

test('a CSV: quotes, either separator, and no more rows than asked for', () => {
  assert.deepEqual(rowsOf('a,b\r\n"x, ""y""","two\nlines"\n\n1,\n', 10), [
    ['a', 'b'],
    ['x, "y"', 'two\nlines'],
    ['1', ''],
  ])
  assert.deepEqual(rowsOf('a;b\n1,5;2', 10), [
    ['a', 'b'],
    ['1,5', '2'],
  ])
  assert.equal(rowsOf('a\nb\nc\nd', 2).length, 2)
})

test('the pictures of a chat, one after the other', () => {
  const file = (url: string, mime = 'image/png') => ({ url, name: url, mime })
  const files = [file('1'), file('2', 'application/pdf'), file('3')]
  assert.equal(pictureFrom(files, '1', 1)?.url, '3')
  assert.equal(pictureFrom(files, '3', -1)?.url, '1')
  assert.equal(pictureFrom(files, '3', 1), null)
  assert.equal(pictureFrom(files, '2', 1), null)
})
