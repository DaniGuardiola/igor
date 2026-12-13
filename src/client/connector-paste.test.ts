import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseSetupJson, splitCommandLine } from './connector-paste'

test('a pasted command line: env assignments, program, arguments', () => {
  assert.deepEqual(splitCommandLine('npx -y @foo/server'), { env: [], program: 'npx', args: ['-y', '@foo/server'] })
  assert.deepEqual(splitCommandLine('API_KEY=abc REGION="eu west" npx foo'), {
    env: [
      ['API_KEY', 'abc'],
      ['REGION', 'eu west'],
    ],
    program: 'npx',
    args: ['foo'],
  })
  assert.deepEqual(splitCommandLine('env TOKEN=1 uvx srv'), { env: [['TOKEN', '1']], program: 'uvx', args: ['srv'] })
  assert.deepEqual(splitCommandLine("'/Applications/My App/server' --stdio"), { env: [], program: '/Applications/My App/server', args: ['--stdio'] })
  assert.equal(splitCommandLine('npx'), null, 'one word: nothing to move')
  assert.equal(splitCommandLine('  '), null)
  assert.deepEqual(splitCommandLine('A=1'), null, 'a lone assignment is left alone')
  assert.deepEqual(splitCommandLine('npx "open'), { error: "A double quote isn't closed." })
  // flags with = after the program stay arguments
  assert.deepEqual(splitCommandLine('node server.js --port=3'), { env: [], program: 'node', args: ['server.js', '--port=3'] })
})

test('the JSON setup block from MCP docs', () => {
  const claude = `{
    "mcpServers": {
      "github": {
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-github"],
        "env": { "GITHUB_PERSONAL_ACCESS_TOKEN": "<TOKEN>" }
      }
    }
  }`
  assert.deepEqual(parseSetupJson(claude), {
    kind: 'command',
    name: 'github',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    env: [['GITHUB_PERSONAL_ACCESS_TOKEN', '<TOKEN>']],
  })
  // one entry without the braces, with a trailing comma
  assert.deepEqual(parseSetupJson(`"notes": { "command": "uvx", "args": ["notes-mcp"] },`), { kind: 'command', name: 'notes', command: 'uvx', args: ['notes-mcp'], env: [] })
  // the server object itself
  assert.deepEqual(parseSetupJson(`{"command": "node", "args": ["x.js"]}`), { kind: 'command', name: null, command: 'node', args: ['x.js'], env: [] })
  // VS Code's "servers", a web address with headers
  assert.deepEqual(parseSetupJson(`{"servers": {"linear": {"type": "http", "url": "https://mcp.linear.app/mcp", "headers": {"Authorization": "Bearer x"}}}}`), {
    kind: 'url',
    name: 'linear',
    url: 'https://mcp.linear.app/mcp',
    headers: [['Authorization', 'Bearer x']],
  })
  // the whole line in "command"
  assert.deepEqual(parseSetupJson(`{"command": "npx -y pkg", "args": ["--x"]}`), { kind: 'command', name: null, command: 'npx', args: ['-y', 'pkg', '--x'], env: [] })
})

test('setup blocks we cannot use say why; plain commands are not JSON', () => {
  assert.equal(parseSetupJson('npx -y foo'), null)
  assert.equal(parseSetupJson('/usr/bin/node'), null)
  assert.match((parseSetupJson(`{"mcpServers": {"a": {"command": "x"}, "b": {"command": "y"}}}`) as { error: string }).error, /2 servers/)
  assert.match((parseSetupJson(`{"mcpServers": {"a": {"command": "x"`) as { error: string }).error, /isn't complete/)
  assert.match((parseSetupJson(`{"mcpServers": {"a": {"args": []}}}`) as { error: string }).error, /no "command" or "url"/)
  assert.match((parseSetupJson(`{"command": "x", "args": "-y"}`) as { error: string }).error, /args/)
})
