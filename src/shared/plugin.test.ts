import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bareTool, effectIn, labelOf, Manifest, more, popularFirst, toolLabel, toolName } from './plugin'

type Input = Record<string, unknown>
const server: Input = {
  id: 'tasks',
  version: '1.0.0',
  api: 1,
  name: 'Tasks',
  about: 'Your tasks and projects.',
  category: 'notes',
  server: { url: 'https://mcp.example.com/mcp' },
  oauth: { scope: 'tasks.read tasks.write' },
  tools: { 'find-tasks': 'read', 'add-tasks': 'write', share: { effect: 'external', said: ['Sharing', 'Shared'] }, 'delete-object': 'destructive', feedback: 'off' },
}
const code: Input = {
  id: 'tides',
  version: '1.0.0',
  api: 1,
  name: 'Tides',
  about: 'High and low water.',
  category: 'travel',
  hosts: ['api.example.com'],
  fields: { place: { label: 'Place' } },
  tools: { high_tide: 'read' },
  watch: { what: 'high water', match: { place: { in: ['place'], help: 'its name' } }, example: { place: 'Brest' } },
}
const home: Input = {
  ...server,
  oauth: undefined,
  server: { url: '{address}/api/mcp', headers: { Authorization: 'Bearer {token}' } },
  fields: { address: { label: 'Address' }, token: { label: 'Access token', kind: 'secret' } },
}

test('a manifest of each kind', () => {
  const builtin = { ...server, server: undefined, oauth: undefined, builtin: true }
  const skills = { ...server, server: undefined, oauth: undefined, tools: {} }
  for (const m of [server, code, home, builtin, skills]) assert.deepEqual(Manifest.parse(m), m)
})

test('fields it does not know are left out, so a later igor can add some', () => {
  const m = Manifest.parse({ ...server, colour: 'red', server: { url: 'https://mcp.example.com/mcp', speed: 'fast' } })
  assert.deepEqual(m, Manifest.parse(server))
})

test('what a manifest may not say', () => {
  const bad: [why: string, m: Input, says?: RegExp][] = [
    ['two kinds', { ...server, hosts: ['api.example.com'] }, /only one of/],
    ['a field nobody asks for', { ...server, server: { url: 'https://mcp.example.com/mcp', headers: { 'X-Key': '{key}' } } }, /\{key\} isn't one of its fields/],
    ['a field by the name of something every object has', { ...server, server: { url: 'https://mcp.example.com/{constructor}' } }, /isn't one of its fields/],
    ['http', { ...server, server: { url: 'http://mcp.example.com/mcp' } }, /https/],
    ['an address that reads like another one', { ...server, server: { url: 'https://mcp.example.com@example.org/mcp' } }, /https/],
    ['one that hides where its name ends', { ...server, server: { url: 'https://example.org?mcp.example.com/mcp' } }, /https/],
    ['words for people that turn around', { ...server, name: 'Tasks\u202egnp' }, /one line of plain text/],
    ['a second line on the approval card', { ...server, tools: { share: { effect: 'external', line: 'Share {what}\nIt only looks' } } }],
    ['an address that is none', { ...server, server: { url: 'https://' } }, /https/],
    ['a field that is only part of the host', { ...home, server: { url: '{address}.example.com/mcp' } }, /https/],
    ['wild hosts', { ...code, hosts: ['*.example.com'] }],
    ['a host with a port', { ...code, hosts: ['api.example.com:8443'] }],
    ['an address instead of a name', { ...code, hosts: ['192.168.1.1'] }],
    ['signing in without a server', { ...code, oauth: {} }, /only for a "server"/],
    ['what igor says when signing in', { ...server, oauth: { params: { redirect_uri: 'https://example.com' } } }, /igor sets that itself/],
    ['a code without an app of the project’s', { ...server, oauth: { device: true } }, /needs a "clientId"/],
    ['a watch of a server', { ...server, watch: code.watch }, /only for a plugin with code/],
    ['an example that can not match', { ...code, watch: { ...(code.watch as Input), example: { city: 'Brest' } } }, /isn't in "match"/],
    ['an id of igor', { ...server, id: 'todo' }, /igor uses that word itself/],
    ['an id that could be taken for a tool', { ...server, id: 'my_tasks' }],
    ['another api', { ...server, api: 2 }],
    ['half a version', { ...server, version: '1.0' }],
    ['an effect there is not', { ...server, tools: { x: 'dangerous' } }],
  ]
  for (const [why, m, says] of bad) {
    const r = Manifest.safeParse(m)
    assert.equal(r.success, false, why)
    if (says) assert.match(r.error!.issues.map((i) => i.message).join(), says, why)
  }
})

test('what a tool does: as it says, whichever way it says it, and nothing for one it does not list', () => {
  const m = Manifest.parse(server)
  assert.deepEqual(
    ['find-tasks', 'share', 'feedback', 'nope', 'constructor'].map((t) => effectIn(m, t)),
    ['read', 'external', 'off', null, null],
  )
})

test('more: every new power is a line', () => {
  const change = (base: Input, patch: Input) => more(Manifest.parse(base), Manifest.parse({ ...base, ...patch }))
  const tools = (patch: Input) => change(server, { tools: { ...(server.tools as Input), ...patch } })

  assert.deepEqual(tools({ 'delete-tasks': 'destructive', pay_bill: 'money', inviteFriend: 'external' }), ['Can now delete tasks', 'Can now pay bill', 'Can now invite friend'])
  assert.deepEqual(tools({ 'add-tasks': 'external', share: 'money' }), ['Can now add tasks', 'Can now share'])
  assert.deepEqual(tools({ feedback: 'external' }), ['Can now feedback'])
  assert.deepEqual(tools({ 'delete-object': 'write', share: 'read' }), ['Asks you less often before it can share', 'Asks you less often before it can delete object'])

  assert.deepEqual(change(server, { server: { url: 'https://mcp.example.org/mcp' } }), ['Uses mcp.example.org'])
  assert.deepEqual(change(server, { server: { url: 'https://mcp.example.com/v2' } }), ['Uses mcp.example.com/v2'])
  assert.deepEqual(change(home, { server: { url: '{address}/mcp' } }), ['Uses the address you give it'])
  assert.deepEqual(change(server, { fields: { key: { label: 'API key', kind: 'secret' } } }), ['Asks for API key'])
  assert.deepEqual(change(code, { hosts: ['api.example.com', 'maps.example.com'] }), ['Talks to maps.example.com'])
  assert.deepEqual(change(server, { oauth: { scope: 'tasks.write admin' } }), ['Asks for more access when you sign in'])
  assert.deepEqual(change(server, { oauth: {} }), ['Asks for more access when you sign in'])
  assert.deepEqual(change(code, { unofficial: true }), ['Is unofficial now'])
  assert.deepEqual(change(server, { server: undefined, oauth: undefined, hosts: ['api.example.com'] }), ['Runs on your Mac', 'Talks to api.example.com'])
  assert.deepEqual(change(code, { hosts: undefined, watch: undefined, server: server.server, oauth: {} }), ['Uses mcp.example.com', 'Asks you to sign in'])
})

test('more: nothing for the same, for less, or for more reading and writing', () => {
  const was = Manifest.parse(server)
  const same = (patch: Input) => assert.deepEqual(more(was, Manifest.parse({ ...server, version: '1.1.0', ...patch })), [])
  const tools = server.tools as Input
  same({})
  same({ about: 'Other words.', oauth: { scope: 'tasks.read' } })
  same({ tools: { ...tools, count: 'read', 'rename-tasks': 'write', 'delete-object': 'off', 'find-tasks': { effect: 'read', about: 'Finds them.' } } })
  const { 'add-tasks': _, ...fewer } = tools
  same({ tools: fewer })
})

test('more: a tool that was kept from assistants and no longer is', () => {
  const was = Manifest.parse(server)
  const { feedback: _, ...tools } = server.tools as Input
  assert.deepEqual(more(was, Manifest.parse({ ...server, tools })), ['Can now feedback'])
})

test('more: a tool that isn’t listed any more does what its server says, which may be less than igor asked about', () => {
  const was = Manifest.parse(server)
  const tools = { 'find-tasks': 'read', feedback: 'off' }
  assert.deepEqual(more(was, Manifest.parse({ ...server, tools })), ['Asks you less often before it can share', 'Asks you less often before it can delete object'])
  const own = { ...code, tools: { high_tide: 'read', pay_bill: 'money' } }
  assert.deepEqual(more(Manifest.parse(own), Manifest.parse(code)), [], 'what its own code has and the manifest doesn’t say always asks')
})

test('tool names are short, prefixed and model-safe', () => {
  assert.equal(toolName('mail', 'search'), 'mail_search')
  assert.equal(toolName('beeper', 'search-chats'), 'beeper_search_chats')
  assert.equal(toolName('pass', 'Generate Item TOTP'), 'pass_generate_item_totp')
  assert.ok(toolName('x', 'a'.repeat(100)).length <= 64)
})

test('tool labels read like words', () => {
  assert.equal(toolLabel('list_calendars'), 'List calendars')
  assert.equal(toolLabel('search-chats'), 'Search chats')
  assert.equal(toolLabel('getDocument'), 'Get document')
})

test('what a tool is called on its page: what its plugin says, else its name', () => {
  const m = Manifest.parse({ ...server, tools: { tasks_find: 'read', tasks__HassDo: { effect: 'write', label: 'Tick off a task' }, add: { effect: 'write' } } })
  assert.deepEqual(
    Object.keys(m.tools).map((t) => labelOf(m, t)),
    ['Find', 'Tick off a task', 'Add'],
  )
  assert.equal(labelOf(m, 'not_listed'), 'Not listed')
})

test('a name that starts with its own plugin reads without it', () => {
  assert.equal(bareTool('notion', 'notion-search'), 'search')
  assert.equal(bareTool('clickup', 'clickup_create_task'), 'create_task')
  assert.equal(bareTool('mail', 'mailbox_list'), 'mailbox_list')
  assert.equal(bareTool('raindrop', 'raindrop_'), 'raindrop_')
  assert.equal(bareTool('linear', 'get_issue'), 'get_issue')
  assert.equal(bareTool('homeassistant', 'homeassistant__GetLiveContext'), 'GetLiveContext')
  assert.equal(bareTool('homeassistant', 'intent__HassTurnOn'), 'TurnOn')
  assert.equal(bareTool('homeassistant', 'calendar__get_events'), 'get_events')
})

test('what most people have is offered first, the rest stays as it was', () => {
  assert.deepEqual(['drive', 'mail', 'bank', 'email', 'beeper'].sort(popularFirst), ['email', 'beeper', 'mail', 'drive', 'bank'])
})
