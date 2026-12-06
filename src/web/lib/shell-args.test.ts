import assert from 'node:assert/strict'
import { test } from 'node:test'
import { joinArgs, quoteArg, splitArgs } from './shell-args'

test('splits on whitespace', () => {
  assert.deepEqual(splitArgs('-y  @modelcontextprotocol/server-everything').args, ['-y', '@modelcontextprotocol/server-everything'])
  assert.deepEqual(splitArgs('   ').args, [])
  assert.deepEqual(splitArgs('').args, [])
  assert.deepEqual(splitArgs('a\tb\nc').args, ['a', 'b', 'c'])
})

test('respects quotes', () => {
  assert.deepEqual(splitArgs(`--root "/Users/sam/My Notes" --name 'two words'`).args, ['--root', '/Users/sam/My Notes', '--name', 'two words'])
  assert.deepEqual(splitArgs(`--x="a b"c`).args, ['--x=a bc'])
  assert.deepEqual(splitArgs(`"" ''`).args, ['', ''])
  assert.deepEqual(splitArgs(`'it"s'`).args, ['it"s'])
  assert.deepEqual(splitArgs(`"say \\"hi\\""`).args, ['say "hi"'])
  assert.deepEqual(splitArgs(`'no \\escape'`).args, ['no \\escape'])
})

test('backslashes escape outside quotes', () => {
  assert.deepEqual(splitArgs('My\\ Notes x').args, ['My Notes', 'x'])
  assert.deepEqual(splitArgs('a \\\nb').args, ['a', 'b'])
})

test('reports an unclosed quote but still guesses', () => {
  const r = splitArgs(`--name "half open`)
  assert.equal(r.error, "A double quote isn't closed.")
  assert.deepEqual(r.args, ['--name', 'half open'])
  assert.equal(splitArgs(`'x`).error, "A single quote isn't closed.")
  assert.equal(splitArgs('fine').error, null)
})

test('quotes only when needed and round-trips', () => {
  assert.equal(quoteArg('-y'), '-y')
  assert.equal(quoteArg('@scope/pkg@1.2.0'), '@scope/pkg@1.2.0')
  assert.equal(quoteArg('two words'), `'two words'`)
  assert.equal(quoteArg(''), `''`)
  for (const args of [
    ['-y', '@modelcontextprotocol/server-everything'],
    ['--root', '/Users/sam/My Notes', "it's", 'say "hi" $HOME', ''],
  ]) {
    assert.deepEqual(splitArgs(joinArgs(args)).args, args)
  }
})
