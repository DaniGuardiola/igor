import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fillIn, parseSetupJson, readSetup, splitCommandLine, type Setup } from './connector-paste'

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
  assert.match((parseSetupJson(`{"mcpServers": {"a": {"command": "x"`) as { error: string }).error, /isn’t complete/)
  assert.match((parseSetupJson(`{"mcpServers": {"a": {"args": []}}}`) as { error: string }).error, /no "command" or "url"/)
  assert.match((parseSetupJson(`{"command": "x", "args": "-y"}`) as { error: string }).error, /args/)
})

const read = (text: string) => readSetup(text) as Setup
const short = (text: string) => {
  const { name, transport, missing } = read(text)
  return [name, transport, missing.map((m) => m.key)]
}

test('anything from a server’s docs, in one field', () => {
  const npm = (pkg: string, args: string[] = [], env = {}) => ({ kind: 'npm', package: pkg, args, env })
  const runs = (command: string, args: string[], env = {}) => ({ kind: 'command', command, args, env })
  assert.equal(readSetup('  \n'), null)
  assert.deepEqual(short('@modelcontextprotocol/server-github'), ['Github', npm('@modelcontextprotocol/server-github'), []])
  assert.deepEqual(short('https://www.npmjs.com/package/mcp-notes'), ['Notes', npm('mcp-notes'), []])
  assert.deepEqual(short('$ npx -y @acme/notes-mcp --root "/My Notes"'), ['Notes', npm('@acme/notes-mcp', ['--root', '/My Notes']), []])
  assert.deepEqual(short('API_KEY=<your key> REGION=eu npx -y mcp-maps'.replace('<your key>', '"<your key>"')), ['Maps', npm('mcp-maps', [], { API_KEY: '', REGION: 'eu' }), ['API_KEY']])
  assert.deepEqual(short('uvx mcp-server-time --zone UTC'), ['Time', runs('uvx', ['mcp-server-time', '--zone', 'UTC']), []])
  assert.deepEqual(short('docker run -i --rm ghcr.io/acme/weather-mcp-server:1.2'), ['Weather', runs('docker', ['run', '-i', '--rm', 'ghcr.io/acme/weather-mcp-server:1.2']), []])
  assert.deepEqual(short('/opt/tools/mcp_notes.py'), ['Notes', runs('/opt/tools/mcp_notes.py', []), []])
  assert.deepEqual(short('{"mcpServers":{"my-maps":{"command":"npx","args":["-y","mcp-maps"],"env":{"KEY":"YOUR_API_KEY","LANG":"en"}}}}'), [
    'My maps',
    npm('mcp-maps', [], { KEY: '', LANG: 'en' }),
    ['KEY'],
  ])
  assert.deepEqual(short('```sh\nnpx -y mcp-maps\n```'), ['Maps', npm('mcp-maps'), []])
  assert.deepEqual(short('https://mcp.notion.com/mcp'), ['Notion', { kind: 'url', url: 'https://mcp.notion.com/mcp', headers: {} }, []])
  assert.deepEqual(short('https://example.com/mcp\nAuthorization: Bearer abc\nX-Team: 7'), [
    'Example',
    { kind: 'url', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer abc', 'X-Team': '7' } },
    [],
  ])
  assert.deepEqual(short('claude mcp add --transport http acme https://mcp.acme.example/mcp --header "Authorization: Bearer YOUR_TOKEN"'), [
    'Acme',
    { kind: 'url', url: 'https://mcp.acme.example/mcp', headers: { Authorization: '' } },
    ['Authorization'],
  ])
  assert.deepEqual(short('claude mcp add -s user maps -e KEY=1 -- npx -y mcp-maps --fast'), ['Maps', npm('mcp-maps', ['--fast'], { KEY: '1' }), []])
})

test('what can’t be used is said', () => {
  for (const text of ['npx "open', 'ftp://example.com/mcp --x', 'https://example.com/mcp\nhello', '{"mcpServers": {', 'claude mcp add maps']) {
    const r = readSetup(text)
    if (text.startsWith('ftp')) assert.ok(r && 'transport' in r, 'a command like any other: igor says it isn’t there')
    else assert.ok(r && 'error' in r, text)
  }
})

test('the missing values are filled in; “Bearer” isn’t said twice', () => {
  const s = read('https://example.com/mcp\nAuthorization: Bearer <token>')
  const at = (v: string) => fillIn(s, { Authorization: v })
  assert.deepEqual(at(' abc '), { kind: 'url', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer abc' } })
  assert.deepEqual(at('Bearer abc'), at('abc'))
})
