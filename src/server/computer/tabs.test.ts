import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AGENT_TAB_IDLE_MS, ingestTabLists, parseTabList, recordTabs, remapByUrl, staleTabs } from './tabs'

const sample = `{"success":true,"data":{"tabs":[{"active":false,"tabId":"t1","targetId":"A","url":"https://a.com/","type":"page"},{"active":true,"tabId":"t2","targetId":"B","url":"https://b.com/","type":"page"}]},"error":null}`

test('parseTabList reads agent-browser JSON', () => {
  assert.deepEqual(parseTabList('\n' + sample + '\n'), [
    { targetId: 'A', url: 'https://a.com/', active: false },
    { targetId: 'B', url: 'https://b.com/', active: true },
  ])
  assert.deepEqual(parseTabList('garbage'), [])
  assert.deepEqual(parseTabList('{"success":false}'), [])
})

test('recordTabs: active tab used now, known inactive keeps its time', () => {
  let m = recordTabs({}, 'juniper', parseTabList(sample), 1000)
  assert.equal(m.A.lastUsed, 1000)
  assert.equal(m.B.lastUsed, 1000)
  m = recordTabs(m, 'juniper', parseTabList(sample), 5000)
  assert.equal(m.A.lastUsed, 1000)
  assert.equal(m.B.lastUsed, 5000)
  assert.equal(m.B.agentId, 'juniper')
})

test('staleTabs closes idle tabs and forgets gone ones', () => {
  const m = {
    A: { agentId: 'juniper', url: 'a', lastUsed: 0 },
    B: { agentId: 'juniper', url: 'b', lastUsed: AGENT_TAB_IDLE_MS },
    C: { agentId: 'juniper', url: 'c', lastUsed: 0 },
  }
  const r = staleTabs(m, ['A', 'B'], AGENT_TAB_IDLE_MS + 10)
  assert.deepEqual(r.close, ['A'])
  assert.deepEqual(Object.keys(r.map), ['B'])
})

test('remapByUrl re-attaches restored tabs, each page once', () => {
  const m = {
    old1: { agentId: 'juniper', url: 'https://x/', lastUsed: 1 },
    old2: { agentId: 'juniper', url: 'https://x/', lastUsed: 2 },
    old3: { agentId: 'juniper', url: 'https://gone/', lastUsed: 3 },
  }
  const r = remapByUrl(m, [
    { id: 'n1', url: 'https://x/' },
    { id: 'n2', url: 'https://sam/' },
  ])
  assert.deepEqual(Object.keys(r), ['n1'])
  assert.equal(r.n1.lastUsed, 1)
})

test('ingestTabLists: the wrapper\'s lists are taken in once per change, gone sessions forgotten', () => {
  const out = `max\t100\t${sample}\nmax-ab12cd34\t50\t{"success":true,"data":{"tabs":[{"active":true,"targetId":"C","url":"https://c.com/","type":"page"}]}}\n`
  let r = ingestTabLists({}, {}, out)
  assert.deepEqual(Object.keys(r.tabs).sort(), ['A', 'B', 'C'])
  assert.equal(r.tabs.B.lastUsed, 100_000, 'used when the list was written')
  assert.equal(r.tabs.C.agentId, 'max-ab12cd34')
  assert.deepEqual(r.seen, { max: 100_000, 'max-ab12cd34': 50_000 })
  // an unchanged file isn't taken in again (the tab keeps its time); a session whose list is gone goes
  const before = { ...r.tabs, B: { ...r.tabs.B, lastUsed: 1 } }
  r = ingestTabLists(before, r.seen, `max\t100\t${sample}\n`)
  assert.equal(r.tabs.B.lastUsed, 1)
  assert.deepEqual(r.seen, { max: 100_000 })
  assert.deepEqual(ingestTabLists({}, {}, 'junk\n\n').tabs, {})
})
