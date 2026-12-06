import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeTool, summarizeSteps } from './tool-labels'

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
