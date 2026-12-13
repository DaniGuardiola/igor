import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activityLine, describeTool, isOpaque, summarizeSteps, toolWords } from './tool-labels'

const tool = (name: string, args = '', status: 'running' | 'done' = 'done') => ({
  type: 'tool' as const,
  toolCallId: name,
  name,
  args,
  status,
})

test('connector tools read like plain words', () => {
  assert.deepEqual(describeTool(tool('mail_query', '{"query":"invoice from Example Energy"}')), {
    label: 'Searched mail',
    detail: 'invoice from Example Energy',
    kind: 'mail',
  })
  assert.equal(describeTool(tool('mail_query', '', 'running')).label, 'Searching mail')
  assert.equal(describeTool(tool('calendar_list_events')).label, 'Checked calendar')
  assert.equal(describeTool(tool('mail_send')).label, 'Sent an email')
  assert.equal(describeTool(tool('beeper_send_message')).label, 'Sent a message')
  assert.equal(describeTool(tool('calendar_create_event')).label, 'Added an event')
})

test('words for any tool, by its verb and what it is about', () => {
  assert.deepEqual(toolWords('find-tasks', 'Todoist'), { doing: 'Searching Todoist', done: 'Searched Todoist' })
  assert.deepEqual(toolWords('getWeather', 'the weather'), { doing: 'Checking the weather', done: 'Checked the weather' })
  assert.deepEqual(toolWords('turn-on', 'your home'), { doing: 'Using your home: turn on', done: 'Used your home: turn on' })
})

test('igor tools and built-ins have fixed labels', () => {
  assert.equal(describeTool(tool('mcp__igor__remember')).label, 'Remembered')
  assert.equal(describeTool(tool('WebSearch', '{"query":"weather"}')).label, 'Searched the web')
  assert.deepEqual(describeTool(tool('command_execution', '{"command":"browser open https://x.com"}')), { label: 'Ran a command', detail: 'browser open https://x.com', kind: 'computer' })
})

test('unknown tools fall back to their words', () => {
  assert.equal(describeTool(tool('frobnicate_widget')).label, 'Frobnicate widget')
})

test('a group of steps summarizes to one line', () => {
  const parts = [tool('mail_query'), tool('mail_query'), tool('calendar_search'), tool('WebSearch'), tool('remember')]
  assert.equal(summarizeSteps(parts), 'Searched mail · searched calendar · searched the web · +1 more')
  assert.equal(summarizeSteps([{ type: 'thinking', text: 'hm' }]), 'Thought it through')
})

test('the status line says what it does, never a raw ID', () => {
  const uri = 'pass://cHsTo9OsS5TI2cpZdv7TiNWuuzuaxQjeMqKGpcoEbIdsnjaJfnKZFH3KmsjqO9VX7e2E4g4'
  assert.equal(activityLine('pass_view_item', { uri }), 'Checking passwords')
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

test('only whole connector names count, and unknown tools are left to the connector', () => {
  assert.equal(activityLine('mailchimp_list_campaigns', {}), null)
  assert.equal(activityLine('homeassistant_call_service', {}), null)
  assert.equal(activityLine('calendar_create_calendar', { name: 'Work' }), 'Adding to calendar')
  assert.equal(activityLine('calendar_create_event', { summary: 'Dinner' }), 'Adding an event')
  assert.equal(activityLine('beeper_send_message', { chatID: '!aXbQrTfLmZpWkvJyHU:example.org', text: 'hi' }), 'Sending a message')
})

test("a private turn's note sums up as a note", () => {
  assert.equal(summarizeSteps([{ type: 'text', text: 'nothing new', private: true }]), 'Kept a note')
})
