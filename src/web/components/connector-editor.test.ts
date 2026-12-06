import assert from 'node:assert/strict'
import { test } from 'node:test'
import { draftFromTransport, tidyDraft, transportFromDraft } from './connector-editor'

const npm = (text: string) => tidyDraft({ ...draftFromTransport(null), kind: 'npm', package: text })
const short = (t: ReturnType<typeof npm>) => ({ kind: t.draft.kind, package: t.draft.package, command: t.draft.command, args: t.draft.args, name: t.name })

test('pasted into Package: a name, a link, an npx line, a JSON block', () => {
  assert.deepEqual(short(npm('@modelcontextprotocol/server-github')), { kind: 'npm', package: '@modelcontextprotocol/server-github', command: '', args: '', name: 'github' })
  assert.equal(npm('https://www.npmjs.com/package/mcp-notes').draft.package, 'mcp-notes')
  const line = npm('TOKEN=x npx -y @scope/mcp-notes --root "/a b"')
  assert.deepEqual(short(line), { kind: 'npm', package: '@scope/mcp-notes', command: '', args: "--root '/a b'", name: 'notes' })
  assert.deepEqual(
    line.draft.env.map((r) => [r.key, r.value]),
    [['TOKEN', 'x']],
  )
  const json = npm('{"mcpServers":{"my-notes":{"command":"npx","args":["-y","@scope/mcp-notes"],"env":{"KEY":"1"}}}}')
  assert.deepEqual(short(json), { kind: 'npm', package: '@scope/mcp-notes', command: '', args: '', name: 'my-notes' })
})

test("what isn't a package moves to the form it fits", () => {
  assert.deepEqual(short(npm('uvx mcp-server-time')), { kind: 'command', package: '', command: 'uvx', args: 'mcp-server-time', name: null })
  assert.equal(npm('{"mcpServers":{"x":{"url":"https://x.example/mcp"}}}').draft.kind, 'url')
})

test('the transport to save', () => {
  const base = draftFromTransport(null)
  assert.deepEqual(transportFromDraft({ ...base, kind: 'npm', package: 'mcp-notes@2', args: '--ro' }).transport, { kind: 'npm', package: 'mcp-notes@2', args: ['--ro'], env: {} })
  assert.equal(transportFromDraft({ ...base, kind: 'npm' }).error, 'Type the name of the package.')
  assert.equal(transportFromDraft({ ...base, kind: 'npm', package: './folder' }).error, "That isn't the name of an npm package.")
})
