import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Flow } from '../flow'
import { Runtime } from './own'

test('what a newer igor needs comes by itself, once, and connecting meanwhile waits for it', async () => {
  let there = false
  let tries = 0
  let finish = (_ok: boolean) => {}
  const r = new Runtime(
    'the app',
    () => there,
    () =>
      new Promise((ok, no) => {
        tries++
        finish = (worked) => {
          there = worked
          if (worked) ok()
          else no(new Error('No internet.'))
        }
      }),
  )
  assert.equal(r.missing()!.detail, Runtime.COMING)
  assert.equal(r.missing()!.detail, Runtime.COMING)
  assert.equal(tries, 1)
  finish(false)
  await new Promise((ok) => setTimeout(ok))
  // not all the time
  assert.equal(r.missing()!.detail, 'No internet.')
  assert.equal(tries, 1)

  const a = new Flow(0, () => {})
  const b = new Flow(0, () => {})
  const both = [r.ensure(a), r.ensure(b)]
  assert.equal(a.step!.title, 'Getting the app ready')
  await new Promise((ok) => setTimeout(ok))
  finish(true)
  await Promise.all(both)
  assert.equal(tries, 2)
  assert.equal(r.missing(), null)
})
