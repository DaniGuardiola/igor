import assert from 'node:assert/strict'
import { test } from 'node:test'
import { joinWords, quote, withQuote, wordsOf } from './quote'

test('a quote is the start of what was said', () => {
  const cases: [string, string][] = [
    ['See you **Friday**.', '> See you **Friday**.'],
    ['Two things:\n\n- one\n- two\n- three\n- four', '> Two things:\n> - one\n> - two\n> - three…'],
    ['| Place | Time |\n|---|---|\n| Bistro | 21:00 |', '> | Place | Time |\n> |---|---|\n> | Bistro | 21:00 |'],
    ['```sh\nls\npwd\nwhoami\ndate\n```', '> ```sh\n> ls\n> pwd\n> whoami…'],
    ['> said before\n\nYes, do it.', '> Yes, do it.'],
    ['> only a quote', '> only a quote'],
  ]
  for (const [said, quoted] of cases) assert.equal(quote(said), quoted)
  const long = quote('word '.repeat(200))
  assert.ok(long.length < 310 && long.endsWith('word…'))
})

test('the answer comes after an empty line', () => {
  assert.equal(withQuote({ who: 'Juniper', text: 'Book it?' }, 'yes'), '> Book it?\n\nyes')
  assert.equal(withQuote(null, 'yes'), 'yes')
})

test('only what a person sees of a message is copied or quoted', () => {
  const file = { type: 'file', fileId: 'f', name: 'bill.pdf', mime: 'application/pdf', size: 1 } as const
  assert.equal(wordsOf([{ type: 'thinking', text: 'hm' }, { type: 'text', text: 'note', private: true }, file, { type: 'text', text: 'Here. ' }]), 'Here.')
  assert.equal(wordsOf([file]), 'bill.pdf')
})

test('words go after the others, and under a quote', () => {
  assert.equal(joinWords('Tell Sam ', 'I’m late'), 'Tell Sam I’m late')
  assert.equal(joinWords('', 'I’m late'), 'I’m late')
  assert.equal(joinWords('> Book it?', 'yes'), '> Book it?\n\nyes')
})
