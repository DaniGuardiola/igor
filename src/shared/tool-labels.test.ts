import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ToolWords } from '@shared/types'
import { activityLine, describeTool, isOpaque, summarizeSteps, toolWords } from './tool-labels'

const tool = (name: string, args = '', status: 'running' | 'done' | 'error' = 'done', words?: ToolWords) => ({
  type: 'tool' as const,
  toolCallId: name,
  name,
  words,
  args,
  status,
})

test("a connector's call reads as it was said when it started", () => {
  const words = { doing: 'Sending an email', done: 'Sent an email', from: 'mail' }
  assert.deepEqual(describeTool(tool('mail_send', '{"to":"ana@example.com"}', 'running', words)), { label: 'Sending an email', detail: 'ana@example.com', kind: 'other', from: 'mail' })
  assert.equal(describeTool(tool('mail_send', '', 'done', words)).label, 'Sent an email')
  assert.equal(summarizeSteps([tool('mail_send', '', 'running', words), tool('WebSearch')]), 'Sent an email · searched the web')
})

test('from before calls came with words: the verb and the first word of the name', () => {
  assert.deepEqual(describeTool(tool('mail_query', '{"query":"invoice from Example Energy"}')), {
    label: 'Searched mail',
    detail: 'invoice from Example Energy',
    kind: 'other',
    from: null,
  })
  assert.equal(describeTool(tool('mcp__igor__mail_query', '', 'running')).label, 'Searching mail')
  assert.equal(describeTool(tool('calendar_list_events')).label, 'Checked calendar')
  assert.equal(describeTool(tool('homeassistant_turn_on')).label, 'Homeassistant turn on')
})

test('words for any tool, by its verb and what it is about', () => {
  assert.deepEqual(toolWords('find-tasks', 'Todoist'), { doing: 'Searching Todoist', done: 'Searched Todoist' })
  assert.deepEqual(toolWords('getWeather', 'the weather'), { doing: 'Checking the weather', done: 'Checked the weather' })
  assert.deepEqual(toolWords('turn-on', 'your home'), { doing: 'Using your home: turn on', done: 'Used your home: turn on' })
})

test('igor tools and built-ins have fixed labels', () => {
  assert.equal(describeTool(tool('mcp__igor__remember')).label, 'Remembered')
  assert.equal(describeTool(tool('WebSearch', '{"query":"weather"}')).label, 'Searched the web')
  assert.deepEqual(describeTool(tool('command_execution', '{"command":"browser open https://x.com"}')), { label: 'Ran a command', detail: 'browser open https://x.com', kind: 'computer', from: null })
})

test('unknown tools fall back to their words', () => {
  assert.equal(describeTool(tool('frobnicate_widget')).label, 'Frobnicate widget')
})

test('a group of steps summarizes to one line', () => {
  const parts = [tool('mail_query'), tool('mail_query'), tool('calendar_search'), tool('WebSearch'), tool('remember')]
  assert.equal(summarizeSteps(parts), 'Searched mail · searched calendar · searched the web · +1 more')
  assert.equal(summarizeSteps([{ type: 'thinking', text: 'hm' }]), 'Thought it through')
})

test('what failed says so, unless it worked when it was tried again', () => {
  const words = { doing: 'Sending an email', done: 'Sent an email', from: 'mail' }
  const failed = tool('mail_send', '', 'error', words)
  assert.equal(describeTool(failed).label, 'Sending an email failed')
  assert.equal(summarizeSteps([failed, tool('WebSearch')]), 'Sending an email failed · searched the web')
  assert.equal(summarizeSteps([failed, tool('mail_send', '', 'done', words)]), 'Sent an email')
})

test('the main argument is never a raw ID', () => {
  const uri = 'pass://cHsTo9OsS5TI2cpZdv7TiNWuuzuaxQjeMqKGpcoEbIdsnjaJfnKZFH3KmsjqO9VX7e2E4g4'
  assert.equal(describeTool(tool('pass_view_item', JSON.stringify({ uri, name: uri }))).detail, null)
  assert.equal(describeTool(tool('mail_query', JSON.stringify({ query: 'invoice' }))).detail, 'invoice')
  assert.equal(describeTool(tool('web_fetch', JSON.stringify({ url: 'https://example.com/a/very/long/path?x=1' }))).detail, 'https://example.com/a/very/long/path?x=1')
})

test('IDs are opaque, words and addresses are not', () => {
  const ids = [
    'pass://cHsTo9OsS5TI2cpZdv7TiN',
    'cHsTo9OsS5TI2cpZdv7TiNWuuzu==',
    'dCUfPoTU2/XJ0KF4xRgZ6EGrBYmhaxP04OwLyHv+TkzJ6YKkeUNjJpOk==',
    '6595e3b5-1234-4abc-8def-0123456789ab',
    '!aXbQrTfLmZpWkvJyHU:example.org',
    '<6595e3b5-1234-4abc-8def-0123456789ab@example.com>',
  ]
  for (const id of ids) assert.ok(isOpaque(id), id)
  const words = [
    'dinner with Sam',
    'https://example.com/some/long/page',
    '/home/igor/files/report.pdf',
    'file:///Users/sam/files/report.pdf',
    'pass://Personal/GitHub',
    'sam@example.com',
    'short_id',
    'Tax_documents_2025-2026',
    'tax-documents-2026-spain',
    'ProtonMailBridgeSetupGuide',
    'igor-computer-macos-app',
  ]
  for (const ok of words) assert.ok(!isOpaque(ok), ok)
})

test("the status line has words for igor's own tools only", () => {
  assert.equal(activityLine('computer_request_human'), 'Asking for your hands')
  assert.equal(activityLine('mail_search'), null)
})

test("a private turn's note sums up as a note", () => {
  assert.equal(summarizeSteps([{ type: 'text', text: 'nothing new', private: true }]), 'Kept a note')
})
