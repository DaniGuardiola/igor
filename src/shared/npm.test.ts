import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fromNpx, npmName, npmPackage } from './npm'

test('npm packages: a name, a scope, a version, or the link to its page', () => {
  assert.equal(npmPackage(' mcp-server-time '), 'mcp-server-time')
  assert.equal(npmPackage('@modelcontextprotocol/server-everything'), '@modelcontextprotocol/server-everything')
  assert.equal(npmPackage('@scope/name@1.2.3-beta.1'), '@scope/name@1.2.3-beta.1')
  assert.equal(npmPackage('name@latest'), 'name@latest')
  assert.equal(npmPackage('https://www.npmjs.com/package/@scope/name'), '@scope/name')
  assert.equal(npmPackage('npmjs.com/package/name?activeTab=readme'), 'name')
  assert.equal(npmPackage('https://www.npmjs.com/package/@scope/name/v/1.2.3'), '@scope/name@1.2.3')
})

test('npm packages: nothing that npx would take for something else', () => {
  for (const bad of [
    '',
    '-y',
    '--package=x',
    '@scope',
    '@scope/',
    'a b',
    'a/b',
    './folder',
    '../x',
    '/abs',
    'file:x',
    'github:a/b',
    'git+https://x.example/a.git',
    'https://x.example/a.tgz',
    'x;rm',
    '$(x)',
    'a@b@c',
    'x'.repeat(300),
  ])
    assert.equal(npmPackage(bad), null, bad)
})

test('the name without its version', () => {
  assert.equal(npmName('@scope/name@1.2.3'), '@scope/name')
  assert.equal(npmName('@scope/name'), '@scope/name')
  assert.equal(npmName('name@latest'), 'name')
})

test('a pasted npx line', () => {
  assert.deepEqual(fromNpx('npx', ['-y', '@scope/name@1', '--root', '/x']), { package: '@scope/name@1', args: ['--root', '/x'] })
  assert.deepEqual(fromNpx('npx', ['name']), { package: 'name', args: [] })
  assert.equal(fromNpx('npx', ['-p', 'a', 'b']), null, 'a package and another command: that stays a command')
  assert.equal(fromNpx('npx', ['-y']), null)
  assert.equal(fromNpx('uvx', ['name']), null)
})
