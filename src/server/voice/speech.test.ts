import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { MessagePart } from '@shared/types'
import { inWords, letters, markHeard, Sentences, spoken } from './speech'

const cut = (text: string, size = 5) => {
  const s = new Sentences()
  return [...(text.match(new RegExp(`[^]{1,${size}}`, 'g')) ?? []).flatMap((d) => s.add(d)), ...s.end()].map((t) => t.trim())
}

test('sentences come out whole, whatever pieces they came in', () => {
  const text = 'Dr. Ruiz is in at 9.30 a.m. on Friday. Shall I book it? Yes…\n\nThree things:\n1. Milk\n2. Eggs'
  for (const size of [1, 3, 200]) assert.deepEqual(cut(text, size), ['Dr. Ruiz is in at 9.30 a.m. on Friday.', 'Shall I book it?', 'Yes…', 'Three things:', '1. Milk', '2. Eggs'])
})

test('code is never read, and what comes after it is', () => {
  assert.deepEqual(cut('Run this:\n```sh\nrm -rf build. Then x.\n```\nThen tell me.', 4), ['Run this:', 'Then tell me.'])
  assert.deepEqual(cut('Like so ```a. b.'), ['Like so'])
})

test('a sentence that never ends is said clause by clause', () => {
  const parts = cut(`${'there is this one thing, '.repeat(12)}and that is it`)
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 160))
})

test('what only makes sense on a screen is left out', () => {
  const cases: [string, string][] = [
    ['**Two** options: _this_ and `that`', 'Two options: this and that.'],
    ['See [the page](https://a.b/c?d=e) 👍', 'See the page.'],
    ['It’s at https://www.example.com/a/very/long?path=1.', 'It’s at example.com'],
    ['## Friday', 'Friday.'],
    ['- Milk', 'Milk.'],
    ['| Mon | Tue |', 'Mon, Tue.'],
    ['|---|---|', ''],
    ['🎉', ''],
    ['---', ''],
    ['snake_case_name stays', 'snake case name stays.'],
  ]
  for (const [text, said] of cases) assert.equal(spoken(text).replace(/\.$/, ''), said.replace(/\.$/, ''), text)
})

test('numbers are said the way people say them', () => {
  const cases: [string, string][] = [
    ['at 9:30', 'at nine thirty.'],
    ['at 9:00', "at nine o'clock."],
    ['at 21:05', 'at nine oh five PM.'],
    ['at 9 am or 5:15pm', 'at nine AM or five fifteen PM.'],
    ['It costs $42.50.', 'It costs forty-two dollars and fifty cents.'],
    ['€1,200', 'one thousand two hundred euros.'],
    ['12,50 €', 'twelve euros and fifty cents.'],
    ['£1', 'one pound.'],
    ['in 2026', 'in twenty twenty-six.'],
    ['in 1905', 'in nineteen oh five.'],
    ['20% of 350', 'twenty percent of three hundred and fifty.'],
    ['3.14', 'three point one four.'],
    ['5-7 days', 'five to seven days.'],
    ['21°C', 'twenty-one degrees.'],
    ['the 3rd', 'the 3rd.'],
    ['code 0451', 'code zero four five one.'],
    ['It’s 21° and sunny, with lows of 12°.', 'It’s twenty-one degrees and sunny, with lows of twelve degrees.'],
    ['70°F today', 'seventy degrees Fahrenheit today.'],
    ['1,000,000 people', 'one million people.'],
    ['$1,500,000', 'one million five hundred thousand dollars.'],
    ['$1.5 million or €20k', 'one point five million dollars or twenty thousand euros.'],
    ['20 km/h, and/or less', 'twenty kilometres per hour, or less.'],
    ['2–3 PM', 'two to three PM.'],
    ['12:30-13:30', 'twelve thirty to one thirty PM.'],
    ['555-123-4567', 'five five five, one two three, four five six seven.'],
    ['2026-12-28', 'December twenty-eight, twenty twenty-six.'],
    ['version 4.0.2', 'version four point zero point two.'],
    ['call 612345678', 'call six one two three four five six seven eight.'],
  ]
  for (const [text, said] of cases) assert.equal(spoken(text), said, text)
  assert.equal(inWords(999_999), 'nine hundred and ninety-nine thousand nine hundred and ninety-nine')
  assert.equal(inWords(1_005), 'one thousand and five')
})

test('what they missed of a message is marked at whole words, however its texts are split', () => {
  const [one, two] = ['It’s booked. ', '\nBring your passport, and be there at eight.']
  const parts: MessagePart[] = [
    { type: 'text', text: one },
    { type: 'thinking', text: 'Hm.' },
    { type: 'text', text: two },
  ]
  const heard = (from: number, to = Infinity) => markHeard(parts, [[from, to]]).flatMap((p) => (p.type === 'text' ? [p.heard === undefined ? 'all' : p.text.slice(0, p.heard)] : []))
  const first = letters(one)
  assert.deepEqual(heard(0), ['', ''])
  assert.deepEqual(heard(6), ['It’s ', ''], 'in the middle of a word')
  assert.deepEqual(heard(first), ['all', ''])
  assert.deepEqual(heard(first + letters('Bring your')), ['all', '\nBring your '])
  assert.deepEqual(heard(first + letters(two)), ['all', 'all'])
  assert.deepEqual(heard(0, first), ['', 'all'], 'they heard what came after it')
  const at = (text: string, from: number) => text.slice(0, (markHeard([{ type: 'text', text }], [[from, Infinity]])[0] as { heard: number }).heard)
  assert.equal(at('It’s at [Corner Bistro](https://example.com/a) at eight.', 15), 'It’s at ', 'not in the middle of a link')
  assert.equal(at('It’s **at eight sharp** then.', 9), 'It’s ', 'nor of what is bold')
  assert.deepEqual(markHeard(markHeard(parts, [[0, Infinity]]), []), parts, 'and it can be taken back')
})
