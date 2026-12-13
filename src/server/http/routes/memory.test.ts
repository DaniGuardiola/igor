// What's written in a note or in "About you" is never lost: not to a new note, and not to somebody who writes at the same time.
import { makeServices, newAgent } from '../../threads/testkit'
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { Hono } from 'hono'
import { createApp } from '../server'
import { localKey } from '../auth'

const k = makeServices()
after(() => k.dispose())
const app: Hono = createApp(k.s) as unknown as Hono
const agent = await newAgent(k.s)

const ask = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(`http://localhost${path}`, {
    method,
    headers: { host: 'localhost', 'x-igor-key': localKey(), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as any }
}
const newNote = (title: string, scope = 'agent') => ask('POST', '/api/memory/file', { title, scope, agentId: agent.id })
const read = async (path: string) => (await ask('GET', `/api/memory/file?path=${encodeURIComponent(path)}`)).json.content
const name = (r: { json: { path: string } }) => r.json.path.split('/').pop()

test('a new note takes a file of its own, in any alphabet', async () => {
  const first = await newNote('Travel')
  assert.deepEqual([first.status, first.json.scope, first.json.title, name(first)], [201, 'agent', 'Travel', 'travel.md'])
  await ask('PUT', '/api/memory/file', { path: first.json.path, content: '# Travel\n\n- aisle seat\n' })
  assert.equal(name(await newNote('travel!')), 'travel-2.md')
  assert.equal(await read(first.json.path), '# Travel\n\n- aisle seat\n')

  assert.equal(name(await newNote('Café in Porto')), 'cafe-in-porto.md')
  assert.equal(name(await newNote('旅行の予定')), '旅行の予定.md')
  assert.equal(name(await newNote('यात्रा')), 'यात्रा.md')
  assert.equal(name(await newNote('✈️')), 'note.md')
  assert.equal(name(await newNote('!!!')), 'note-2.md')

  const shared = await newNote('Travel', 'shared')
  assert.equal(shared.json.path, 'shared/memory/travel.md')
  const written = await ask('POST', '/api/memory/file', { title: 'Wine', text: 'Vinho verde.', scope: 'shared' })
  assert.equal(await read(written.json.path), '# Wine\n\nVinho verde.\n')
  assert.equal((await newNote('  ')).status, 400)
  assert.equal((await ask('POST', '/api/memory/file', { title: 'x', scope: 'agent' })).status, 400)
  assert.equal((await ask('POST', '/api/memory/file', { title: 'x', scope: 'agent', agentId: 'nobody' })).status, 404)
})

test('a note that changed meanwhile is not written over', async () => {
  const { path } = (await newNote('Plants')).json
  const was = await read(path)
  // the assistant, at the same time
  await ask('PUT', '/api/memory/file', { path, content: '# Plants\n\nWater on Sundays.\n' })
  const no = await ask('PUT', '/api/memory/file', { path, content: '# Plants\n\nThe fern is new.\n', was })
  assert.deepEqual([no.status, no.json.content], [409, '# Plants\n\nWater on Sundays.\n'])
  assert.equal(await read(path), '# Plants\n\nWater on Sundays.\n')
  assert.equal((await ask('PUT', '/api/memory/file', { path, content: '# Plants\n\nBoth.', was: no.json.content })).status, 200)
  // the end of the last line isn't a change
  assert.equal((await ask('PUT', '/api/memory/file', { path, content: '# Plants\n', was: '# Plants\n\nBoth.' })).status, 200)
  // deleted meanwhile
  await ask('DELETE', `/api/memory/file?path=${encodeURIComponent(path)}`)
  assert.deepEqual(await ask('PUT', '/api/memory/file', { path, content: 'x', was: '# Plants\n' }), { status: 409, json: { error: 'This note was changed meanwhile.', content: '' } })
  assert.equal((await ask('GET', `/api/memory/file?path=${encodeURIComponent(path)}`)).status, 404)
})

test('“About you” neither, whoever wrote in it', async () => {
  assert.equal((await ask('PUT', '/api/profile', { name: 'Sam', about: 'Lives in Lisbon.' })).status, 200)
  await ask('PUT', '/api/memory/file', { path: 'shared/USER.md', content: 'Lives in Lisbon.\nHas a dog.\n' })
  const no = await ask('PUT', '/api/profile', { name: 'Sammy', about: 'Lives in Porto.', aboutWas: 'Lives in Lisbon.' })
  assert.deepEqual([no.status, no.json.content], [409, 'Lives in Lisbon.\nHas a dog.'])
  assert.equal((await ask('GET', '/api/profile')).json.name, 'Sam', 'nothing of it was saved')
  const yes = await ask('PUT', '/api/profile', { name: 'Sammy', about: 'Lives in Porto.\nHas a dog.', aboutWas: no.json.content })
  assert.deepEqual([yes.status, yes.json.about], [200, 'Lives in Porto.\nHas a dog.'])
  // only the name: the text isn't in question
  assert.equal((await ask('PUT', '/api/profile', { name: 'Sam' })).json.about, 'Lives in Porto.\nHas a dog.')
})

test('notes are found by what is in them', async () => {
  const { path } = (await newNote('Restaurants')).json
  await ask('PUT', '/api/memory/file', { path, content: '# Restaurants\n\n- Corner Bistro: terrace\n- José’s place: no bookings\n' })
  const find = async (q: string) => (await ask('GET', `/api/memory?agentId=${agent.id}&q=${encodeURIComponent(q)}`)).json.map((f: any) => [f.title, f.line])
  assert.deepEqual(await find('jose'), [['Restaurants', 'José’s place: no bookings']])
  assert.deepEqual(await find('BISTRO bookings'), [['Restaurants', 'Corner Bistro: terrace']])
  assert.deepEqual(await find('restaurants'), [['Restaurants', 'Corner Bistro: terrace']])
  assert.deepEqual(await find('bistro tokyo'), [])
  assert.ok((await find('')).length > 3)
})
