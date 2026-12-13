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
  assert.deepEqual(splitCommandLine('npx "open'), { error: 'A double quote isn’t closed.' })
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
  const s = read(text)
  return [s.name, fillIn(s, {}), s.missing.map((m) => m.label)]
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
    { kind: 'url', url: 'https://mcp.acme.example/mcp', headers: { Authorization: 'Bearer ' } },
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

test('a package that’s only called mcp has the name of who makes it', () => {
  assert.deepEqual([read('npx @playwright/mcp@latest').name, read('npx -y @acme/mcp-tides').name], ['Playwright', 'Tides'])
})

test('the missing values are filled in; “Bearer” isn’t said twice', () => {
  const s = read('https://example.com/mcp\nAuthorization: Bearer <token>')
  const at = (v: string) => fillIn(s, { [s.missing[0]!.mark]: v })
  assert.deepEqual(at(' abc '), { kind: 'url', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer abc' } })
  assert.deepEqual(at('Bearer abc'), at('abc'))
})

test('what’s only an example inside a command or an address is asked for, too', () => {
  const asked = (text: string) => read(text).missing.map((m) => m.label)
  const filled = (text: string, ...typed: string[]) => {
    const s = read(text)
    const t = fillIn(s, Object.fromEntries(s.missing.map((m, i) => [m.mark, typed[i]!])))
    return t.kind === 'url' ? [t.url, t.headers] : t.kind === 'command' && s.missing.length && !t.args.length ? t.command : t.args
  }
  const ask = (text: string, labels: string[], typed: string[], is: unknown) => {
    assert.deepEqual(asked(text), labels, text)
    assert.deepEqual(filled(text, ...typed), is, text)
  }
  ask('npx -y mcp-maps --api-key YOUR_API_KEY --units metric', ['API key'], ['k1'], ['--api-key', 'k1', '--units', 'metric'])
  ask('npx -y mcp-maps --key=<token>', ['Token'], ['k1'], ['--key=k1'])
  ask('npx -y mcp-maps --key sk-xxxxxxxx', ['Key'], ['k1'], ['--key', 'k1'])
  ask(`npx mcp-remote https://maps.example.com/mcp --header "Authorization: Bearer \${AUTH_TOKEN}"`, ['Auth token'], ['k1'], ['https://maps.example.com/mcp', '--header', 'Authorization: Bearer k1'])
  ask('npx -y @acme/mcp-files /path/to/notes /path/to/other/files', ['Folder', 'Folder'], ['/a b', '/c'], ['/a b', '/c'])
  ask('uvx mcp-git --repository /path/to/git/repo', ['Repository'], ['/r'], ['mcp-git', '--repository', '/r'])
  ask('https://maps.example.com/mcp?apiKey=YOUR_KEY&v=2', ['Key'], ['a&b'], ['https://maps.example.com/mcp?apiKey=a%26b&v=2', {}])
  ask('https://<your-workspace>.example.com/mcp\nX-Key: your-key', ['Workspace', 'X-Key'], ['acme', 'k'], ['https://acme.example.com/mcp', { 'X-Key': 'k' }])
  ask('claude mcp add maps -e URL=https://{region}.example.com -- npx -y mcp-maps', ['Region'], ['eu'], [])
  ask('node /absolute/path/to/server/build/index.js', ['index.js'], ['/srv/index.js'], ['/srv/index.js'])
  ask('npx -y @acme/mcp-files /Users/username/Desktop', ['Folder'], ['/a'], ['/a'])
  ask('A=1 /path/to/mcp-notes', ['Mcp notes'], ['/bin/mcp-notes'], '/bin/mcp-notes')
  // a key may have been copied with how it starts, and an address instead of a name
  for (const typed of ['k1', 'fc-k1']) ask('npx -y mcp-maps --key fc-YOUR_API_KEY', ['API key'], [typed], ['--key', 'fc-k1'])
  ask('npx -y mcp-maps --key "sk-..."', ['Key'], ['sk-1'], ['--key', 'sk-1'])
  for (const typed of ['home.example:8123', 'http://home.example:8123/']) ask('http://<your-home>/api/mcp', ['Home'], [typed], ['http://home.example:8123/api/mcp', {}])
  const home = read('http://<your-home>:8123/api/mcp?key=<key>')
  assert.deepEqual([home.name, home.missing.map((m) => m.isSecret)], ['Home', [false, true]])
  ask('{"mcpServers":{"maps":{"url":"<YOUR_MCP_URL>"}}}', ['Mcp URL'], ['https://maps.example.com/mcp'], ['https://maps.example.com/mcp', {}])
  // "${AUTH}" is the variable beside it, and a variable can be JSON
  const env = (block: object, typed: string) => {
    const s = read(JSON.stringify({ maps: { command: 'npx', ...block } }))
    const t = fillIn(s, { [s.missing[0]!.mark]: typed })
    return [s.missing.length, t.kind === 'npm' && t.args, t.kind === 'npm' && t.env]
  }
  assert.deepEqual(env({ args: ['mcp-remote', 'https://a.example/mcp', '--header', 'Authorization:${AUTH}'], env: { AUTH: 'Bearer <token>' } }, 'k'), [
    1,
    ['https://a.example/mcp', '--header', 'Authorization:${AUTH}'],
    { AUTH: 'Bearer k' },
  ])
  assert.deepEqual(env({ args: ['mcp-maps'], env: { HEADERS: '{"Authorization": "Bearer ntn_****", "Version": "1"}' } }, 'ntn_k'), [
    1,
    [],
    { HEADERS: '{"Authorization": "Bearer ntn_k", "Version": "1"}' },
  ])
  // the same one twice is one question
  ask('npx -y mcp-maps --in {team} --out {team}', ['Team'], ['a'], ['--in', 'a', '--out', 'a'])
  // these are meant as they are
  for (const text of ['npx -y mcp-maps --glob "*.{js,ts}" --json \'{"a":1}\' --name my-maps', 'docker run -i --rm -e KEY acme/mcp', 'npx -y mcp-maps --dir /Users/sam/Notes [a]', 'uvx here-mcp'])
    assert.deepEqual(asked(text), [], text)
})
