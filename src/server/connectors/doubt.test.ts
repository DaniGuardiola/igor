// A connector isn't ready because its app is there: it has to let igor in.
import { makeServices } from '../threads/testkit'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { paths } from '../config'
import { broken, ready, writeLinked } from './common'
import { createConnectors } from './connectors'
import { calendar } from '../../../plugins/calendar'
import { mail } from '../../../plugins/mail'

test('a sign-in that doesn’t work isn’t ready, and a quick look later doesn’t change that', async () => {
  const k = makeServices()
  const connectors = createConnectors(k.s)
  const real = { now: Date.now, health: mail.health, deepCheck: mail.deepCheck }
  mail.health = async () => ready
  mail.deepCheck = async () => broken('It doesn’t let igor in.')
  try {
    writeLinked('mail', { account: 'sam@example.com' })
    assert.equal((await connectors.check('mail')).state, 'error')
    Date.now = () => real.now() + 5 * 60_000
    assert.equal((await connectors.get('mail'))!.state, 'error')
    mail.deepCheck = async () => ready
    Date.now = () => real.now() + 10 * 60_000
    assert.equal((await connectors.get('mail'))!.state, 'ready')
  } finally {
    Date.now = real.now
    mail.health = real.health
    mail.deepCheck = real.deepCheck
    await connectors.stop()
    await k.dispose()
  }
})

test('two who ask at once get the same answer from one look', async () => {
  const k = makeServices()
  const connectors = createConnectors(k.s)
  const real = mail.health
  let looks = 0
  // like Proton Drive, which lets one in at a time and takes "busy" for a good sign
  mail.health = async () => {
    if (++looks > 1) return ready
    await new Promise((r) => setTimeout(r, 20))
    return broken('No internet.')
  }
  try {
    writeLinked('mail', { account: 'sam@example.com' })
    const both = await Promise.all([connectors.get('mail'), connectors.get('mail')])
    assert.deepEqual(
      both.map((c) => c!.state),
      ['error', 'error'],
    )
  } finally {
    mail.health = real
    await connectors.disconnect('mail')
    await connectors.stop()
    await k.dispose()
  }
})

test('a quick look that ends after a thorough one doesn’t overrule it, and a slow one holds nobody up', async () => {
  const k = makeServices()
  const connectors = createConnectors(k.s)
  const real = { now: Date.now, health: mail.health, deepCheck: mail.deepCheck }
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  mail.health = () => held.then(() => ready)
  mail.deepCheck = async () => broken('It doesn’t let igor in.')
  try {
    writeLinked('mail', { account: 'sam@example.com' })
    const quick = connectors.get('mail')
    await connectors.check('mail')
    release()
    assert.equal((await quick)!.state, 'error')
    assert.equal((await connectors.get('mail'))!.state, 'error')
    mail.deepCheck = () => new Promise(() => {})
    Date.now = () => real.now() + 5 * 60_000
    assert.equal((await connectors.get('mail'))!.state, 'error')
  } finally {
    Object.assign(mail, { health: real.health, deepCheck: real.deepCheck })
    Date.now = real.now
    await connectors.disconnect('mail')
    await connectors.stop()
    await k.dispose()
  }
})

test('disconnecting waits for the server to be gone before the sign-in is ended', async () => {
  const k = makeServices()
  const connectors = createConnectors(k.s)
  const real = { health: calendar.health, deepCheck: calendar.deepCheck, disconnect: calendar.disconnect }
  const { launch } = calendar.mcp!
  const runs = (pid: number) => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  calendar.health = calendar.deepCheck = async () => ready
  calendar.mcp!.launch = () => ({ transport: 'stdio', command: process.execPath, args: [path.join(import.meta.dirname, 'test-fixtures/mcp-fixture.mjs')], env: process.env })
  let alive: boolean | null = null
  try {
    writeLinked('calendar', { account: 'sam@example.com' })
    assert.equal((await connectors.check('calendar')).state, 'ready')
    const [[pid]] = JSON.parse(fs.readFileSync(path.join(paths.home, 'connectors.pids'), 'utf8'))
    assert.ok(runs(pid))
    calendar.disconnect = async () => void (alive = runs(pid))
    await connectors.disconnect('calendar')
    assert.equal(alive, false)
  } finally {
    Object.assign(calendar, real)
    calendar.mcp!.launch = launch
    await connectors.stop()
    await k.dispose()
  }
})
