import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ToolEffect } from '@shared/types'
import { describeCall, detailOf, needsApproval } from './policy'

const t = (effect: ToolEffect, name = 'x_tool', origin = 'mail') => ({ name, origin, effect })

test('smart: read/write free, external only in background runs, money/destructive always', () => {
  assert.equal(needsApproval(t('read'), 'smart', false), false)
  assert.equal(needsApproval(t('write'), 'smart', false), false)
  assert.equal(needsApproval(t('external'), 'smart', true), false)
  assert.equal(needsApproval(t('external'), 'smart', false), true)
  assert.equal(needsApproval(t('money'), 'smart', true), true)
  assert.equal(needsApproval(t('destructive'), 'smart', true), true)
})

test('send_to_user, send_file and react never ask, in any mode', () => {
  for (const mode of ['smart', 'always', 'never'] as const) {
    assert.equal(needsApproval(t('external', 'send_to_user', 'igor'), mode, false), false)
    assert.equal(needsApproval(t('external', 'send_file', 'igor'), mode, false), false)
    assert.equal(needsApproval(t('write', 'react', 'igor'), mode, false), false)
  }
})

test('always: everything outside igor asks; igor/scheduler writes and reads do not', () => {
  assert.equal(needsApproval(t('external'), 'always', true), true)
  assert.equal(needsApproval(t('write'), 'always', true), true)
  assert.equal(needsApproval(t('write', 'remember', 'igor'), 'always', true), false)
  assert.equal(needsApproval(t('write', 'schedule', 'scheduler'), 'always', true), false)
  assert.equal(needsApproval(t('read'), 'always', true), false)
})

test('never: nothing asks', () => {
  for (const e of ['read', 'write', 'external', 'money', 'destructive'] as const) assert.equal(needsApproval(t(e), 'never', false), false)
})

test("the owner's per-tool choice wins over effect and mode", () => {
  const ask = { ...t('read'), approval: 'ask' as const }
  const allow = { ...t('destructive'), approval: 'allow' as const }
  for (const mode of ['smart', 'always', 'never'] as const) {
    for (const userInitiated of [true, false]) {
      assert.equal(needsApproval(ask, mode, userInitiated), true, `ask in ${mode}`)
      assert.equal(needsApproval(allow, mode, userInitiated), false, `allow in ${mode}`)
    }
  }
  // tools that talk to the owner stay free even if marked 'ask'
  assert.equal(needsApproval({ ...t('external', 'send_to_user', 'igor'), approval: 'ask' }, 'always', false), false)
  // no choice: the usual rules
  assert.equal(needsApproval({ ...t('money'), approval: undefined }, 'smart', true), true)
})

test('describeCall uses describe() or a readable default', () => {
  assert.equal(describeCall({ name: 'mail_send', describe: (a: any) => `Email ${a.to}` }, { to: 'ana@x.com' }), 'Email ana@x.com')
  assert.equal(describeCall({ name: 'mail_send' }, { to: 'ana@x.com', body: 'hi' }), 'Mail send (to: ana@x.com, body: hi)')
  assert.equal(
    describeCall(
      {
        name: 'x',
        describe: () => {
          throw new Error('boom')
        },
      },
      {},
    ),
    'X',
  )
  assert.equal(detailOf({ to: 'a', n: 2 }), 'to: a\nn: 2')
})
