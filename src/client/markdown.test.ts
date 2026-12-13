import assert from 'node:assert/strict'
import { test } from 'node:test'
import { asTyped, withoutHalfTable } from './markdown'

test('what someone typed: every line stays one, and only links, code, lists and quotes mean something', () => {
  const cases: [string, string][] = [
    ['hi\nthere', 'hi  \nthere  '],
    ['# not a title', '\\# not a title  '],
    ['a\n---', 'a  \n\\---  '],
    ['![x](https://a.example/b.png)', '\\![x](https://a.example/b.png)  '],
    ['<b>x</b> <https://a.example>', '\\<b>x\\</b> <https://a.example>  '],
    ['2*3*4 and **really**', '2\\*3\\*4 and **really**  '],
    ['`a*b*c <i>`', '`a*b*c <i>`  '],
    ['- one\n- two\n\n> said', '- one  \n- two  \n\n> said  '],
    ['```\n# a <b>\n```\n# b', '```\n# a <b>\n```\n\\# b  '],
    ['> # quoted', '> \\# quoted  '],
  ]
  for (const [typed, drawn] of cases) assert.equal(asTyped(typed), drawn)
})

test('a table shows from when it is one', () => {
  const head = 'Two places:\n\n| Place | Time |'
  for (const half of [head.slice(0, 18), head, `${head}\n`, `${head}\n|---|-`]) assert.equal(withoutHalfTable(half), 'Two places:\n\n')
  assert.equal(withoutHalfTable(`${head}\n|---|---|\n| Bis`), `${head}\n|---|---|\n| Bis`)
  assert.equal(withoutHalfTable('a | b'), 'a | b')
})
