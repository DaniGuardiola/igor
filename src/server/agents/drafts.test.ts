// Drafts (the chat-first setup at /new), self-editing, renames, pictures and the owner's notes.
import { makeServices, testHome, waitFor } from '../threads/testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { ActionPart, Message, ThreadEvent } from '@shared/types'
import { IgorEvent } from '@shared/types'
import { bus } from '../bus'
import { settings, updateSettings } from '../config'
import { getDb } from '../db'
import { createSetup } from '../setup'
import { selfTools } from '../tools/self-tools'
import { igorTools } from '../tools/igor-tools'
import { schedulerToolsFor } from '../tools/providers'
import type { FakeStep, FakeTurn } from '../threads/fake-brain'
import { canonicalMemoryPath } from './folder'
import { avatarFile } from './agents'

const SVG = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#2a9d8f"/></svg>'
const svgData = (svg = SVG) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
const idle = (k: ReturnType<typeof makeServices>, threadId: string) => waitFor(() => !k.s.conversation.isRunning(threadId), 3000, 'run end')
const text = (m: Message) =>
  m.parts
    .filter((p) => p.type === 'text')
    .map((p: any) => p.text)
    .join('\n')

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

test('a draft starts nameless, greets first with the setup rules, and stays off the team', async () => {
  resetOwner()
  const k = services((t) => [{ text: t.turn === 1 ? 'Hi! What should I call you?' : 'ok' }])
  try {
    const other = await k.s.agents.create({ name: 'Otto', description: 'Inbox', instructions: '', brain: 'claude' })
    const setup = createSetup(k.s)
    const draft = await k.s.agents.createDraft({ setup: true, brain: 'chatgpt', timezone: 'America/Denver' })
    assert.equal(draft.setup, true)
    assert.equal(draft.setupReady, false)
    assert.equal(draft.name, '')
    assert.match(draft.slug, /^assistant-[a-z0-9]{6}$/)
    assert.equal(draft.brain, 'chatgpt')
    assert.equal(draft.avatar, null)
    assert.equal(settings().owner.timezone, 'America/Denver', 'first run: the browser zone is saved')
    assert.ok(fs.existsSync(path.join(testHome, 'agents', draft.slug, 'AGENTS.md')))

    await waitFor(() => k.brain.stats.inputs.length === 1, 3000, 'greeting run')
    await idle(k, draft.mainThreadId)
    const input = k.brain.stats.inputs[0].text
    assert.match(input, /The owner just opened your setup/)
    assert.match(input, /don't know their name yet/)
    assert.doesNotMatch(input, /timezone|America\/Denver/, 'the zone is in the prompt, not the greeting cue')
    const prompt = k.brain.stats.systemPrompts.at(-1)!
    assert.match(prompt, /America\/Denver/)
    assert.match(prompt, /You are a new assistant without a name yet/)
    assert.match(prompt, /Getting set up/)
    assert.match(prompt, /finish_setup/)
    assert.match(prompt, /Otto \(otto\)/, 'the team is listed')
    // only the greeting is in the chat: the kickoff note is never stored
    const { messages } = k.s.threads.messages(draft.mainThreadId)
    assert.deepEqual(
      messages.map((m) => [m.role, text(m)]),
      [['assistant', 'Hi! What should I call you?']],
    )
    assert.equal(k.outbound.length, 0, 'nothing pushed anywhere')

    // never on another agent's team, and the index still goes to /new until one is done
    const otherPrompt = k.s.agents.buildSystemPrompt(other, { threadKind: 'main', trigger: 'web' })
    assert.doesNotMatch(otherPrompt, /assistant-/)
    await k.s.agents.remove(other.id)
    assert.equal((await setup.state()).hasAgents, false)
    // a later run is a normal main-thread prompt once setup is done
    await k.s.agents.update(draft.id, { name: 'Wren' }, { by: 'owner' })
    await k.s.agents.update(draft.id, { setup: false }, { by: 'owner' })
    assert.equal((await setup.state()).hasAgents, true)
    const after = k.s.agents.buildSystemPrompt(k.s.agents.get(draft.id)!, { threadKind: 'main', trigger: 'web' })
    assert.doesNotMatch(after, /Getting set up/)
    assert.match(after, /^You are Wren/)
    // the open chat picks that up at its next turn (same thread, a fresh session on the same history)
    const opened = k.brain.stats.opened
    await k.s.conversation.post(draft.mainThreadId, { text: 'thanks', source: 'web' })
    await idle(k, draft.mainThreadId)
    assert.equal(k.brain.stats.opened, opened + 1)
    assert.doesNotMatch(k.brain.stats.systemPrompts.at(-1)!, /Getting set up/)
    assert.equal(k.brain.stats.resumeIds.at(-1), k.brain.stats.resumeIds[0] ?? k.s.threads.getSession(draft.mainThreadId).sessionId)
  } finally {
    await k.dispose()
    resetOwner()
  }
})

test('finishing setup needs a name; the slug follows the name and old ones keep working once done', async () => {
  const k = services()
  try {
    const draft = await k.s.agents.createDraft({ setup: true, brain: 'claude' })
    await idle(k, draft.mainThreadId)
    await assert.rejects(k.s.agents.update(draft.id, { setup: false }), /name first/)
    assert.throws(() => k.s.agents.markSetupReady(draft.id), /name first/)
    await assert.rejects(k.s.agents.update(draft.id, { name: '  ' }), /needs a name/)

    let a = await k.s.agents.update(draft.id, { name: 'Juniper' }, { by: 'agent' })
    assert.equal(a.slug, 'juniper')
    assert.deepEqual(a.previousSlugs, [], "a draft's placeholder slug isn't kept")
    assert.equal(k.s.threads.get(a.mainThreadId)!.title, 'Juniper')
    // first run: the owner's name is part of the basics
    resetOwner()
    assert.throws(() => k.s.agents.markSetupReady(draft.id), /what to call the owner/)
    updateSettings({ owner: { name: 'Sam', timezone: '' } })
    assert.equal(k.s.agents.markSetupReady(draft.id).setupReady, true)

    a = await k.s.agents.update(draft.id, { setup: false }, { by: 'owner' })
    assert.equal(a.setup, false)
    assert.equal(a.setupReady, false)
    assert.throws(() => k.s.agents.markSetupReady(draft.id), /already done/)

    // renames of a finished agent: the folder stays, the old slug is an alias
    const folder = k.s.agents.dir(a)
    fs.mkdirSync(path.join(folder, 'memory'), { recursive: true })
    a = await k.s.agents.update(a.id, { name: 'Juniper Lee' }, { by: 'owner' })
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

    // a discarded draft leaves nothing behind
    const d2 = await k.s.agents.createDraft({ setup: true, brain: 'claude' })
    await idle(k, d2.mainThreadId)
    const dir2 = k.s.agents.dir(d2)
    await k.s.agents.remove(d2.id)
    assert.equal(fs.existsSync(dir2), false)
    assert.ok(!fs.readdirSync(path.join(testHome, 'agents', '.deleted')).some((n) => n.startsWith(path.basename(dir2))))
  } finally {
    await k.dispose()
  }
})

test("the owner's edits reach the agent at its next turn; its own edits don't, but mark selfEditedAt", async () => {
  const k = services()
  try {
    const agent = await k.s.agents.create({ name: 'Ada', description: 'Helps', instructions: 'Be kind.', brain: 'claude' })
    await k.s.agents.update(agent.id, { name: 'Ana' }, { by: 'agent' })
    assert.ok(k.s.agents.get(agent.id)!.selfEditedAt)
    assert.deepEqual(k.s.agents.takeNotes(agent.id), {})

    const before = k.s.agents.get(agent.id)!.selfEditedAt
    await k.s.agents.update(agent.id, { name: 'Ada', description: 'Runs errands', avatar: svgData() }, { by: 'owner' })
    await k.s.agents.update(agent.id, { name: 'Adele', instructions: 'Be brief.', connectors: ['mail'] }, { by: 'owner' })
    assert.equal(k.s.agents.get(agent.id)!.selfEditedAt, before, 'owner edits never touch selfEditedAt')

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

test('self-edit tools: profile, picture, instructions, owner profile, finish_setup', async () => {
  resetOwner()
  const k = services()
  try {
    const draft = await k.s.agents.createDraft({ setup: true, brain: 'claude' })
    await idle(k, draft.mainThreadId)
    const tools = await k.s.tools.forAgent(k.s.agents.get(draft.id)!)
    const run = (name: string, args: unknown) => tools.find((t) => t.name === name)!.run(args, {} as any)
    const txt = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? '').join('')
    let changed = 0
    const off = bus.on((e) => e.type === 'agents.changed' && changed++)

    assert.equal((await run('update_profile', {})).isError, true)
    assert.equal((await run('update_profile', { name: ' ' })).isError, true)
    assert.equal((await run('finish_setup', {})).isError, true, 'no name yet')
    let r = await run('update_profile', { name: 'Robin', description: 'Keeps the house running', avatar: { svg: SVG } })
    assert.equal(r.isError, undefined, txt(r))
    assert.match(txt(r), /call finish_setup/, 'a draft with a name is nudged to finish setup')
    let a = k.s.agents.get(draft.id)!
    assert.equal(a.name, 'Robin')
    assert.equal(a.slug, 'robin')
    assert.equal(a.description, 'Keeps the house running')
    assert.match(a.avatar!, /\/d-[a-z0-9]+\.svg$/)
    assert.ok(a.selfEditedAt)
    assert.ok(changed > 0, 'agents.changed was published (Matrix and the web follow it)')
    assert.match(txt(await run('update_profile', { avatar: { svg: '<svg><script/></svg>' } })), /nothing to show/)
    assert.equal((await run('update_profile', { avatar: { file: '/etc/hosts' } })).isError, true)
    const pic = path.join(testHome, 'files', 'pic.png')
    fs.mkdirSync(path.dirname(pic), { recursive: true })
    fs.writeFileSync(pic, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
    r = await run('update_profile', { avatar: { file: pic } })
    assert.equal(r.isError, undefined, txt(r))
    assert.match(k.s.agents.get(draft.id)!.avatar!, /\/u-[a-z0-9]+\.png$/)
    assert.equal((await run('update_profile', { avatar: null })).isError, undefined)
    assert.equal(k.s.agents.get(draft.id)!.avatar, null)

    assert.equal((await run('update_instructions', { instructions: 'x'.repeat(20_001) })).isError, true)
    assert.equal((await run('update_instructions', { instructions: '# Robin\nCalm and tidy.' })).isError, undefined)
    assert.equal(k.s.agents.readInstructions(draft.id), '# Robin\nCalm and tidy.\n')

    assert.match(txt(await run('set_owner_profile', { timezone: 'Mars/Base' })), /not a known timezone/)
    assert.equal((await run('set_owner_profile', { timezone: 'Europe/Madrid' })).isError, undefined)
    assert.equal(settings().owner.name, '', 'a timezone alone saves no name')
    assert.equal((await run('set_owner_profile', { name: 'Sam', about: 'Likes trains.' })).isError, undefined)
    assert.equal(settings().owner.name, 'Sam')
    assert.equal(settings().owner.timezone, 'Europe/Madrid')
    assert.equal(fs.readFileSync(path.join(testHome, 'shared', 'USER.md'), 'utf8'), 'Likes trains.\n')

    r = await run('finish_setup', {})
    assert.equal(r.isError, undefined, txt(r))
    a = k.s.agents.get(draft.id)!
    assert.equal(a.setupReady, true)
    assert.equal(a.setup, true, 'finish_setup never finishes setup by itself')
    assert.doesNotMatch(txt(await run('update_profile', { description: 'Tidy' })), /finish_setup/, 'no nudge once ready')
    assert.deepEqual(k.s.agents.takeNotes(draft.id), {}, 'its own edits make no notes')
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

test('drafts are listed (for the sidebar) but are nobody to ask and have nothing scheduled', async () => {
  const k = services()
  try {
    const draft = await k.s.agents.createDraft({ setup: true, brain: 'claude' })
    await idle(k, draft.mainThreadId)
    assert.ok(
      k.s.agents.list().some((a) => a.id === draft.id),
      'listed (the sidebar shows "Finish setting up")',
    )
    const row = getDb().prepare('SELECT setup, folder FROM agent WHERE id = ?').get(draft.id) as { setup: number; folder: string }
    assert.equal(row.setup, 1)
    assert.equal(row.folder, draft.slug)

    // ask_agent from another assistant can't reach it, by slug or by name
    await k.s.agents.update(draft.id, { name: 'Pip' }, { by: 'agent' })
    const other = await k.s.agents.create({ name: 'Otto', description: '', instructions: '', brain: 'claude' })
    const ask = igorTools(k.s, other).find((t) => t.name === 'ask_agent')!
    for (const who of ['pip', 'Pip']) {
      const r = await ask.run({ agent: who, message: 'hi' }, {} as any)
      assert.equal(r.isError, true, who)
      assert.doesNotMatch(r.content.map((c: any) => c.text).join(''), /Pip \(pip\)/, 'not offered as a target either')
    }
    // no scheduler tools while it's a draft; once done, they're back
    const sched = { ...k.s, scheduler: { ...k.s.scheduler, tools: () => [{ name: 'schedule' } as any] } }
    assert.deepEqual(schedulerToolsFor(sched)(k.s.agents.get(draft.id)!), [])
    assert.equal(schedulerToolsFor(sched)(other).length, 1)
    await k.s.agents.remove(other.id)
  } finally {
    await k.dispose()
  }
})

test("a draft whose brain isn't ready waits quietly, then greets once it is (and picks up what was said)", async () => {
  const k = services((t) => [{ text: t.turn === 1 ? 'Hello there!' : 'ok' }])
  try {
    k.brain.state = 'signed_out'
    const draft = await k.s.agents.createDraft({ setup: true, brain: 'claude' })
    assert.equal(k.s.conversation.isRunning(draft.mainThreadId), false, 'no greeting run while signed out')
    assert.deepEqual(k.s.threads.messages(draft.mainThreadId).messages, [], 'no error notice: the page shows how to sign in')
    assert.equal(await k.s.agents.greet(draft.id), false)

    // the owner wrote anyway: that turn fails (signed out) and leaves a notice
    k.brain.o.failOpen = 'Claude is signed out.'
    await k.s.conversation.post(draft.mainThreadId, { text: 'I need help with my garden', source: 'web' })
    await idle(k, draft.mainThreadId)
    assert.ok(k.s.threads.messages(draft.mainThreadId).messages.some((m) => m.role === 'system'))

    // signed in: brains.changed → greetDrafts; the greeting knows what they wrote
    k.brain.state = 'ready'
    k.brain.o.failOpen = undefined
    const before = k.brain.stats.inputs.length
    await k.s.agents.greetDrafts()
    await waitFor(() => k.brain.stats.inputs.length === before + 1, 3000, 'greeting')
    await idle(k, draft.mainThreadId)
    assert.match(k.brain.stats.inputs.at(-1)!.text, /already wrote:\n> I need help with my garden/)
    assert.ok(k.s.threads.messages(draft.mainThreadId).messages.some((m) => m.role === 'assistant'))
    // once it has said something, never again
    assert.equal(await k.s.agents.greet(draft.id), false)
    await k.s.agents.greetDrafts()
    assert.equal(k.brain.stats.inputs.length, before + 1)
  } finally {
    k.brain.state = 'ready'
    k.brain.o.failOpen = undefined
    await k.dispose()
  }
})

test('an assistant made in one go says hello when asked to, and nothing otherwise', async () => {
  const k = services(() => [{ text: 'Hi, I am Juno.' }])
  try {
    const quiet = await k.s.agents.create({ name: 'Quiet', description: '', instructions: '', brain: 'claude' })
    assert.equal(k.s.conversation.isRunning(quiet.mainThreadId), false)
    const before = k.brain.stats.inputs.length
    const juno = await k.s.agents.create({ name: 'Juno', description: 'Plans the week', instructions: '', brain: 'claude', hello: true })
    assert.equal(juno.setup, false)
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
    await k.s.agents.greetDrafts()
    assert.deepEqual(k.s.threads.messages(juno.mainThreadId).messages, [])
    k.brain.o.failOpen = 'Not yet.'
    await k.s.conversation.post(juno.mainThreadId, { text: 'What is on today?', source: 'web' })
    await idle(k, juno.mainThreadId)

    k.brain.state = 'ready'
    k.brain.o.failOpen = undefined
    const before = k.brain.stats.inputs.length
    await Promise.all([k.s.agents.greetDrafts(), k.s.agents.greetDrafts()])
    await waitFor(() => k.brain.stats.inputs.length >= before + 2, 3000, 'hellos')
    await idle(k, juno.mainThreadId)
    await idle(k, pip.mainThreadId)
    await k.s.agents.greetDrafts()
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
    await k.s.agents.greetDrafts()
    await waitFor(() => replies(juno.mainThreadId) === 1, 3000, 'the second try')
    await idle(k, juno.mainThreadId)
    await k.s.agents.greetDrafts()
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
