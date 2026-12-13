// An assistant's own changes to itself, renames, pictures, its hello, and the owner's notes.
import { makeServices, testHome, waitFor } from '../threads/testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { ActionPart, ThreadEvent } from '@shared/types'
import { IgorEvent } from '@shared/types'
import { bus } from '../bus'
import { settings, updateSettings } from '../config'
import { normalizeAction } from '../tools/action'
import { selfTools } from '../tools/self-tools'
import type { FakeStep, FakeTurn } from '../threads/fake-brain'
import { canonicalMemoryPath } from './folder'
import { avatarFile } from './agents'

const SVG = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#2a9d8f"/></svg>'
const svgData = (svg = SVG) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
const idle = (k: ReturnType<typeof makeServices>, threadId: string) => waitFor(() => !k.s.conversation.isRunning(threadId), 3000, 'run end')

/** services whose agents also get their self-edit tools */
function services(script?: (t: FakeTurn) => FakeStep[]) {
  const k = makeServices({ brain: script ? { script } : {} })
  k.s.tools.addProvider('self', (a) => selfTools(k.s, a))
  return k
}

function resetOwner() {
  updateSettings({ owner: { name: '', timezone: '' } })
  fs.rmSync(path.join(testHome, 'shared', 'USER.md'), { force: true })
}

test('the slug follows the name, and the old ones keep working', async () => {
  const k = services()
  try {
    let a = await k.s.agents.create({ name: 'Juniper', description: '', instructions: '', brain: 'claude' })
    await assert.rejects(k.s.agents.update(a.id, { name: '  ' }), /needs a name/)
    const folder = k.s.agents.dir(a)
    a = await k.s.agents.update(a.id, { name: 'Juniper Lee' }, { by: 'agent' })
    assert.equal(k.s.threads.get(a.mainThreadId)!.title, 'Juniper Lee')
    a = await k.s.agents.update(a.id, { name: 'June' }, { by: 'owner' })
    assert.equal(a.slug, 'june')
    assert.deepEqual(a.previousSlugs, ['juniper-lee', 'juniper'])
    assert.equal(k.s.agents.dir(a), folder)
    assert.equal(k.s.agents.getBySlug('juniper')!.id, a.id)
    assert.equal(k.s.agents.getBySlug('juniper-lee')!.id, a.id)
    // a name equal to the slug's base keeps it; renaming back takes the old slug back
    assert.equal((await k.s.agents.update(a.id, { name: 'june' })).slug, 'june')
    a = await k.s.agents.update(a.id, { name: 'Juniper' })
    assert.equal(a.slug, 'juniper')
    assert.deepEqual(a.previousSlugs, ['june', 'juniper-lee'])
    // nobody else gets an alias someone still answers to
    const other = await k.s.agents.create({ name: 'June', description: '', instructions: '', brain: 'claude' })
    assert.equal(other.slug, 'june-2')
    // memory notes named by slug land in the folder
    assert.equal(canonicalMemoryPath('agents/juniper/memory/x.md'), `agents/${path.basename(folder)}/memory/x.md`)
    assert.equal(canonicalMemoryPath('agents/june/memory/x.md'), `agents/${path.basename(folder)}/memory/x.md`)
    assert.equal(canonicalMemoryPath('shared/memory/x.md'), 'shared/memory/x.md')
  } finally {
    await k.dispose()
  }
})

test("the owner's edits reach the agent at its next turn; its own edits don't", async () => {
  const k = services()
  try {
    const agent = await k.s.agents.create({ name: 'Ada', description: 'Helps', instructions: 'Be kind.', brain: 'claude' })
    await k.s.agents.update(agent.id, { name: 'Ana' }, { by: 'agent' })
    assert.deepEqual(k.s.agents.takeNotes(agent.id), {})

    await k.s.agents.update(agent.id, { name: 'Ada', description: 'Runs errands', avatar: svgData() }, { by: 'owner' })
    await k.s.agents.update(agent.id, { name: 'Adele', instructions: 'Be brief.', connectors: ['mail'] }, { by: 'owner' })

    await k.s.conversation.post(agent.mainThreadId, { text: 'hi', source: 'web' })
    await idle(k, agent.mainThreadId)
    const input = k.brain.stats.inputs.at(-1)!.text
    assert.match(input, /^\[igor · changes the owner made\]\n/)
    assert.match(input, /changed your name to “Adele”/)
    assert.doesNotMatch(input, /“Ada”/, 'a later change of the same kind replaces the earlier note')
    assert.match(input, /one-line description to “Runs errands”/)
    assert.match(input, /changed your picture/)
    assert.match(input, /edited your instructions/)
    assert.match(input, /Now: mail/)
    assert.match(input, /\nhi$/)
    // the session opened with the new name in the prompt
    assert.match(k.brain.stats.systemPrompts.at(-1)!, /^You are Adele/)
    // told once
    await k.s.conversation.post(agent.mainThreadId, { text: 'again', source: 'web' })
    await idle(k, agent.mainThreadId)
    assert.doesNotMatch(k.brain.stats.inputs.at(-1)!.text, /changes the owner made/)
    // untouched default instructions follow the name; written ones don't
    const fresh = await k.s.agents.create({ name: 'Fresh', description: '', instructions: '', brain: 'claude' })
    const defaults = k.s.agents.readInstructions(fresh.id)
    await k.s.agents.update(fresh.id, { name: 'Fresher' })
    assert.equal(k.s.agents.readInstructions(fresh.id), defaults.replace(/Fresh\b/g, 'Fresher'))
    assert.equal(k.s.agents.readInstructions(agent.id), 'Be brief.\n')
  } finally {
    await k.dispose()
  }
})

test('pictures: SVGs are sanitized, kept in a history, reusable, and only the agent’s own', async () => {
  const k = services()
  try {
    const a = await k.s.agents.create({ name: 'Pic', description: '', instructions: '', brain: 'claude' })
    const b = await k.s.agents.create({ name: 'Other Pic', description: '', instructions: '', brain: 'claude' })
    const drawn = await k.s.agents.update(
      a.id,
      { avatar: svgData('<svg viewBox="0 0 10 10"><script>x</script><rect width="9" height="9" onclick="x()"/></svg>') },
      { by: 'agent', avatarKind: 'drawn' },
    )
    assert.match(drawn.avatar!, /^\/avatars\/pic\/d-[a-z0-9]+\.svg$/)
    const file = avatarFile(drawn.avatar!.slice(9))!
    assert.equal(file.mime, 'image/svg+xml')
    const saved = fs.readFileSync(file.path, 'utf8')
    assert.doesNotMatch(saved, /script|onclick/)
    assert.match(saved, /<rect width="9" height="9"\/>/)

    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    await new Promise((r) => setTimeout(r, 5))
    const up = await k.s.agents.update(a.id, { avatar: png }, { by: 'owner' })
    let opts = k.s.agents.avatars(a.id)
    assert.deepEqual(
      opts.map((o) => [o.kind, o.current]),
      [
        ['uploaded', true],
        ['drawn', false],
      ],
    )
    assert.equal(opts[0].url, up.avatar)
    // pick the drawing again by its URL
    const again = await k.s.agents.update(a.id, { avatar: drawn.avatar })
    assert.equal(again.avatar, drawn.avatar)
    await assert.rejects(k.s.agents.update(b.id, { avatar: drawn.avatar }), /isn't one of this assistant's/)
    await assert.rejects(k.s.agents.update(a.id, { avatar: 'data:image/png;base64,AAAA' }), /isn't a PNG/)
    await assert.rejects(k.s.agents.update(a.id, { avatar: svgData('<svg><foo/></svg>') }), /nothing to show/)
    // no more than 12 kept, the current one always
    for (let i = 0; i < 14; i++) await k.s.agents.update(a.id, { avatar: svgData(`<svg viewBox="0 0 10 10"><circle r="${i + 1}"/></svg>`) }, { by: 'agent', avatarKind: 'drawn' })
    opts = k.s.agents.avatars(a.id)
    assert.equal(opts.length, 12)
    assert.equal(opts.filter((o) => o.current).length, 1)
    assert.ok(fs.readdirSync(path.join(k.s.agents.dir(a), 'avatars')).length <= 13)
    // a rename keeps every picture URL working
    const renamed = await k.s.agents.update(a.id, { name: 'Picasso' })
    assert.ok(avatarFile(renamed.avatar!.slice(9)))
  } finally {
    await k.dispose()
  }
})

test('self-edit tools: profile, picture, instructions, owner profile', async () => {
  resetOwner()
  const k = services()
  try {
    const made = await k.s.agents.create({ name: 'Bird', description: '', instructions: '', brain: 'claude' })
    const tools = await k.s.tools.forAgent(made)
    const run = (name: string, args: unknown) => tools.find((t) => t.name === name)!.run(args, {} as any)
    const txt = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? '').join('')
    let changed = 0
    const off = bus.on((e) => e.type === 'agents.changed' && changed++)

    assert.equal((await run('update_profile', {})).isError, true)
    assert.equal((await run('update_profile', { name: ' ' })).isError, true)
    let r = await run('update_profile', { name: 'Robin', description: 'Keeps the house running', avatar: { svg: SVG } })
    assert.equal(r.isError, undefined, txt(r))
    const a = k.s.agents.get(made.id)!
    assert.equal(a.name, 'Robin')
    assert.equal(a.slug, 'robin')
    assert.equal(a.description, 'Keeps the house running')
    assert.match(a.avatar!, /\/d-[a-z0-9]+\.svg$/)
    assert.ok(changed > 0, 'agents.changed was published (Matrix and the web follow it)')
    assert.match(txt(await run('update_profile', { avatar: { svg: '<svg><script/></svg>' } })), /nothing to show/)
    assert.equal((await run('update_profile', { avatar: { file: '/etc/hosts' } })).isError, true)
    const pic = path.join(testHome, 'files', 'pic.png')
    fs.mkdirSync(path.dirname(pic), { recursive: true })
    fs.writeFileSync(pic, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
    r = await run('update_profile', { avatar: { file: pic } })
    assert.equal(r.isError, undefined, txt(r))
    assert.match(k.s.agents.get(made.id)!.avatar!, /\/u-[a-z0-9]+\.png$/)
    assert.equal((await run('update_profile', { avatar: null })).isError, undefined)
    assert.equal(k.s.agents.get(made.id)!.avatar, null)

    assert.equal((await run('update_instructions', { instructions: 'x'.repeat(20_001) })).isError, true)
    assert.equal((await run('update_instructions', { instructions: '# Robin\nCalm and tidy.' })).isError, undefined)
    assert.equal(k.s.agents.readInstructions(made.id), '# Robin\nCalm and tidy.\n')

    assert.match(txt(await run('set_owner_profile', { timezone: 'Mars/Base' })), /not a known timezone/)
    assert.equal((await run('set_owner_profile', { timezone: 'Europe/Madrid' })).isError, undefined)
    assert.equal(settings().owner.name, '', 'a timezone alone saves no name')
    assert.equal((await run('set_owner_profile', { name: 'Sam', about: 'Likes trains.' })).isError, undefined)
    assert.equal(settings().owner.name, 'Sam')
    assert.equal(settings().owner.timezone, 'Europe/Madrid')
    assert.equal(fs.readFileSync(path.join(testHome, 'shared', 'USER.md'), 'utf8'), 'Likes trains.\n')

    assert.deepEqual(k.s.agents.takeNotes(made.id), {}, 'its own edits make no notes')
    off()
  } finally {
    await k.dispose()
    resetOwner()
  }
})

test('show_action: a checked card in the reply, an igor.action event, and a line on Matrix', async () => {
  const k = services((t) =>
    /card/.test(t.input.text)
      ? [
          { text: 'You could connect your calendar.' },
          { tool: 'show_action', args: { action: 'open_connector', target: 'nope', title: 'Calendar' } },
          { tool: 'show_action', args: { action: 'sign_in_brain', target: 'chatgpt', title: '  Sign in to ChatGPT ', note: 'It takes a minute.' } },
          { tool: 'show_action', args: { action: 'add_connector', target: 'ignored', title: 'x'.repeat(61) } },
          { text: 'Tap it when you like.' },
        ]
      : [{ text: 'ok' }],
  )
  try {
    const agent = await k.s.agents.create({ name: 'Cardy', description: '', instructions: '', brain: 'claude' })
    const events: ThreadEvent[] = []
    const off = bus.onThread(agent.mainThreadId, (e) => events.push(e))
    await k.s.conversation.post(agent.mainThreadId, { text: 'show me a card', source: 'matrix', externalId: '$e1' })
    await idle(k, agent.mainThreadId)
    off()
    const msg = k.s.threads.messages(agent.mainThreadId).messages.at(-1)!
    const card: ActionPart = { type: 'action', action: 'sign_in_brain', target: 'chatgpt', title: 'Sign in to ChatGPT', note: 'It takes a minute.' }
    assert.deepEqual(
      msg.parts.filter((p) => p.type !== 'thinking').map((p) => (p.type === 'tool' ? `tool:${p.status}` : p.type === 'action' ? p : p.type)),
      ['text', 'tool:error', 'tool:done', card, 'tool:error', 'text'],
    )
    const actions = events.filter((e) => e.type === 'CUSTOM' && e.data.name === IgorEvent.action)
    assert.equal(actions.length, 1)
    assert.deepEqual((actions[0].data.value as any).part, card)
    assert.match((actions[0].data.value as any).toolCallId, /^call-/)
    // the Matrix reply: the text around the cards (cards don't split a reply), then the card
    const reply = k.outbound.at(-1)!
    assert.equal(reply.kind, 'reply')
    assert.deepEqual(reply.message.parts, [{ type: 'text', text: 'You could connect your calendar.\n\nTap it when you like.' }, card])
  } finally {
    await k.dispose()
  }
})

test('a new assistant says hello when asked to, and nothing otherwise', async () => {
  const k = services(() => [{ text: 'Hi, I am Juno.' }])
  try {
    const quiet = await k.s.agents.create({ name: 'Quiet', description: '', instructions: '', brain: 'claude' })
    assert.equal(k.s.conversation.isRunning(quiet.mainThreadId), false)
    const before = k.brain.stats.inputs.length
    const juno = await k.s.agents.create({ name: 'Juno', description: 'Plans the week', instructions: '', brain: 'claude', hello: true })
    await waitFor(() => k.brain.stats.inputs.length === before + 1, 3000, 'hello')
    await idle(k, juno.mainThreadId)
    assert.match(k.brain.stats.inputs.at(-1)!.text, /just made you/)
    const said = k.s.threads.messages(juno.mainThreadId).messages
    assert.deepEqual(
      said.map((m) => m.role),
      ['assistant'],
      'only its own words are in the chat',
    )
  } finally {
    await k.dispose()
  }
})

test('made before its brain is there, it says hello once it is, and answers what was written by then', async () => {
  const k = services(() => [{ text: 'Hi, I am Juno.' }])
  try {
    k.brain.state = 'waiting'
    const juno = await k.s.agents.create({ name: 'Juno', description: '', instructions: '', brain: 'claude', hello: true })
    const pip = await k.s.agents.create({ name: 'Pip', description: '', instructions: '', brain: 'claude', hello: true })
    await k.s.agents.sayHellos()
    assert.deepEqual(k.s.threads.messages(juno.mainThreadId).messages, [])
    k.brain.o.failOpen = 'Not yet.'
    await k.s.conversation.post(juno.mainThreadId, { text: 'What is on today?', source: 'web' })
    await idle(k, juno.mainThreadId)

    k.brain.state = 'ready'
    k.brain.o.failOpen = undefined
    const before = k.brain.stats.inputs.length
    await Promise.all([k.s.agents.sayHellos(), k.s.agents.sayHellos()])
    await waitFor(() => k.brain.stats.inputs.length >= before + 2, 3000, 'hellos')
    await idle(k, juno.mainThreadId)
    await idle(k, pip.mainThreadId)
    await k.s.agents.sayHellos()
    const said = k.brain.stats.inputs.slice(before).map((i) => i.text)
    assert.equal(said.length, 2, 'once each')
    assert.equal(said.filter((t) => /> What is on today\?/.test(t)).length, 1)
  } finally {
    await k.dispose()
  }
})

test('a hello that failed is said again when its brain is back, or it gets another one', async () => {
  const k = services(() => [{ text: 'Hi, I am Juno.' }])
  const replies = (id: string) => k.s.threads.messages(id).messages.filter((m) => m.role === 'assistant').length
  try {
    k.brain.o.failOpen = 'Claude is signed out.'
    const juno = await k.s.agents.create({ name: 'Juno', description: '', instructions: '', brain: 'claude', hello: true })
    await idle(k, juno.mainThreadId)
    assert.equal(replies(juno.mainThreadId), 0)
    k.brain.state = 'signed_out'
    const pip = await k.s.agents.create({ name: 'Pip', description: '', instructions: '', brain: 'claude', hello: true })
    k.brain.state = 'ready'
    k.brain.o.failOpen = undefined

    await k.s.agents.update(pip.id, { brain: 'chatgpt' }, { by: 'owner' })
    await waitFor(() => replies(pip.mainThreadId) === 1, 3000, 'the hello of the other brain')
    assert.equal(replies(juno.mainThreadId), 0)
    await k.s.agents.sayHellos()
    await waitFor(() => replies(juno.mainThreadId) === 1, 3000, 'the second try')
    await idle(k, juno.mainThreadId)
    await k.s.agents.sayHellos()
    assert.deepEqual([replies(juno.mainThreadId), replies(pip.mainThreadId), k.s.conversation.isRunning(juno.mainThreadId)], [1, 1, false])
  } finally {
    k.brain.state = 'ready'
    k.brain.o.failOpen = undefined
    await k.dispose()
  }
})

test('no hello to one that was written to or deleted while it was being prepared', async () => {
  const k = services(() => [{ text: 'Here you go.' }])
  const list = k.s.connectors.list
  let go = () => {}
  let asked = 0
  k.s.connectors.list = async () => {
    asked++
    await new Promise<void>((r) => (go = r))
    return []
  }
  const make = (name: string) => k.s.agents.create({ name, description: '', instructions: '', brain: 'claude', hello: true })
  try {
    const before = k.brain.stats.inputs.length
    const first = make('Written')
    await waitFor(() => asked === 1)
    const written = k.s.agents.list().find((a) => a.name === 'Written')!
    await k.s.conversation.post(written.mainThreadId, { text: 'What is on today?', source: 'web' })
    await idle(k, written.mainThreadId)
    go()
    await first
    const second = make('Gone')
    await waitFor(() => asked === 2)
    await k.s.agents.remove(k.s.agents.list().find((a) => a.name === 'Gone')!.id)
    go()
    await second
    await idle(k, written.mainThreadId)
    assert.equal(k.brain.stats.inputs.length, before + 1, 'only the answer')
  } finally {
    k.s.connectors.list = list
    await k.dispose()
  }
})

test("the owner's change notes survive a turn that fails", async () => {
  const k = services()
  try {
    const agent = await k.s.agents.create({ name: 'Nell', description: '', instructions: '', brain: 'claude' })
    await k.s.agents.update(agent.id, { avatar: svgData() }, { by: 'owner' })
    k.brain.o.failOpen = 'Claude is signed out.'
    await k.s.conversation.post(agent.mainThreadId, { text: 'hi', source: 'web' })
    await idle(k, agent.mainThreadId)
    assert.match(Object.values(k.s.agents.takeNotes(agent.id)).join('\n'), /changed your picture/, 'put back after the failed turn')
    // put back again, behind a newer note of the same kind
    await k.s.agents.update(agent.id, { avatar: null }, { by: 'owner' })
    k.s.agents.restoreNotes(agent.id, { avatar: 'old picture note', name: 'old name note' })
    assert.deepEqual(k.s.agents.takeNotes(agent.id), { name: 'old name note', avatar: 'The owner removed your picture (you show as your initial now).' })

    // a turn that works takes them for good
    await k.s.agents.update(agent.id, { description: 'Gardens' }, { by: 'owner' })
    k.brain.o.failOpen = undefined
    await k.s.conversation.post(agent.mainThreadId, { text: 'hi again', source: 'web' })
    await idle(k, agent.mainThreadId)
    assert.match(k.brain.stats.inputs.at(-1)!.text, /one-line description to “Gardens”/)
    assert.deepEqual(k.s.agents.takeNotes(agent.id), {})
  } finally {
    k.brain.o.failOpen = undefined
    await k.dispose()
  }
})

test('show_action takes a connection by its name, and a miss gets what is close to it', async () => {
  const k = services()
  const there = (id: string, name: string, description = '') => ({ id, name, description, icon: '', category: 'other', by: null, unofficial: false })
  const plugins = [
    there('homeassistant', 'Home Assistant'),
    there('calendar', 'Proton Calendar'),
    there('cafe', 'Café'),
    ...Array.from({ length: 300 }, (_, i) => there(`p${i}`, `Plugin ${i}`, 'Plays music')),
  ]
  k.s.connectors.plugins = async () => plugins
  k.s.connectors.get = async (id) => (plugins.find((p) => p.id === id) as never) ?? null
  try {
    const agent = await k.s.agents.create({ name: 'Cardy', description: '', instructions: '', brain: 'claude' })
    const show = selfTools(k.s, agent).find((t) => t.name === 'show_action')!
    const said = async (target: string) => {
      const r = await show.run({ action: 'open_connector', target, title: 'Connect it' }, { userInitiated: true } as never)
      return (r.content[0] as { text: string }).text
    }
    for (const it of ['calendar', 'Proton Calendar', 'proton calendar', 'Home Assistant', 'Café']) assert.match(await said(it), /is in your reply/, it)
    assert.equal((normalizeAction({ action: 'open_connector', target: 'Proton Calendar', title: 'x' }) as ActionPart).target, 'calendar', 'and that is where the card leads')
    assert.equal(await said('日記'), 'No connection "日記".')
    assert.equal(await said('Google Calendar'), 'No connection "Google Calendar". Close to it (id: name): calendar: Proton Calendar.')
    assert.equal((await said('music')).split(': Plugin').length, 6, 'five at most')
    assert.equal(await said('zzz'), 'No connection "zzz".')
  } finally {
    await k.dispose()
  }
})
