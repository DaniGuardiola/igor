// The providers: how they are, and signing in to them.
import type { Context, Hono } from 'hono'
import { z } from 'zod'
import type { BrainLogin } from '@shared/api'
import { HarnessError } from '../../brains/harness'
import type { SignInProgress } from '../../brains/types'
import type { Services } from '../../services'
import { isLocalRequest } from '../auth'
import { TimeoutError, withTimeout } from '../../timeout'
import { HttpError, json, notFound } from './common'

export function brainRoutes(api: Hono, s: Services) {
  api.get('/brains', async (c) => c.json(await withTimeout(s.brains.status(), 15_000, 'Checking the providers')))
  // Signing in happens on the provider's own page. From a browser on this machine it comes back by itself;
  // from anywhere else the owner brings back what the page shows.
  const brainOf = (c: Context) => {
    const id = c.req.param('id')
    if (id !== 'claude' && id !== 'chatgpt') throw notFound('Provider')
    return s.brains.get(id)
  }
  const loginFor = (c: Context, p: SignInProgress | null): BrainLogin | null => {
    if (!p) return null
    const here = isLocalRequest((n) => c.req.header(n))
    return { url: here ? p.here : p.elsewhere, returns: here, state: p.state, error: p.error, expiresAt: p.expiresAt }
  }
  /** what a provider (or the computer) said no to is told as it is */
  const signInCall = async <T>(p: Promise<T>, ms: number, what: string, status: 400 | 502 = 502): Promise<T> => {
    try {
      return await withTimeout(p, ms, what)
    } catch (e) {
      throw e instanceof HttpError || e instanceof TimeoutError ? e : new HttpError(status, (e as Error)?.message || `${what} didn’t work.`)
    }
  }
  // Claude Code and Codex in the computer: looking for updates, updating, going back, and when igor does it by itself
  const harness = () => {
    if (!s.brains.harness) throw new HttpError(404, 'There are no updates in this build.')
    return s.brains.harness
  }
  const cliOf = (c: Context) => {
    brainOf(c)
    return c.req.param('id') === 'claude' ? 'claude' : 'codex'
  }
  const said = async (p: Promise<unknown>) => {
    try {
      await p
    } catch (e) {
      throw e instanceof HarnessError ? new HttpError(409, e.message) : e
    }
  }
  const schedule = () => ({ schedule: harness().schedule() })
  api.post('/brains/check', async (c) => {
    await withTimeout(harness().check(), 60_000, 'Looking for updates')
    return c.json(await withTimeout(s.brains.status(), 15_000, 'Checking the providers'))
  })
  api.get('/brains/updates', (c) => c.json(schedule()))
  api.put('/brains/updates', async (c) => {
    const { schedule: to } = await json(c.req, z.object({ schedule: z.enum(['daily', 'weekly', 'manual']) }))
    harness().setSchedule(to)
    return c.json(schedule())
  })
  api.post('/brains/:id/update', async (c) => {
    const cli = cliOf(c)
    // the computer may have to start first
    await said(withTimeout(harness().update(cli), 5 * 60_000, 'Starting the update'))
    return c.json(await withTimeout(brainOf(c).status(), 30_000, 'Checking the provider'))
  })
  api.post('/brains/:id/rollback', async (c) => {
    const cli = cliOf(c)
    await said(withTimeout(harness().rollback(cli), 5 * 60_000, 'Going back'))
    return c.json(await withTimeout(brainOf(c).status(), 30_000, 'Checking the provider'))
  })
  api.get('/brains/:id/login', (c) => c.json(loginFor(c, brainOf(c).signIn.current())))
  // the computer may have to start first
  api.post('/brains/:id/login', async (c) => c.json(loginFor(c, await signInCall(brainOf(c).signIn.start(), 5 * 60_000, 'Starting the sign-in'))))
  api.post('/brains/:id/login/code', async (c) => {
    const { code } = await json(c.req, z.object({ code: z.string().min(1, 'Paste what the page shows.').max(8_000) }))
    const brain = brainOf(c)
    await signInCall(brain.signIn.submit(code), 90_000, 'Checking that', 400)
    return c.json(await withTimeout(brain.status(), 30_000, 'Checking the sign-in'))
  })
  api.delete('/brains/:id/login', async (c) => {
    await signInCall(brainOf(c).signIn.cancel(), 20_000, 'Cancelling')
    return c.json({ ok: true })
  })
  api.post('/brains/:id/logout', async (c) => {
    const brain = brainOf(c)
    await signInCall(brain.signIn.signOut(), 60_000, 'Signing out')
    return c.json(await withTimeout(brain.status(), 30_000, 'Checking the sign-in'))
  })
  api.put('/brains/:id/key', async (c) => {
    const { key } = await json(c.req, z.object({ key: z.string().trim().min(1, 'Paste the key.').max(500) }))
    const brain = brainOf(c)
    if (!brain.signIn.useKey) throw new HttpError(404, 'This provider doesn’t take a key here.')
    await signInCall(brain.signIn.useKey(key), 30_000, 'Trying the key', 400)
    return c.json(await withTimeout(brain.status(), 30_000, 'Checking the key'))
  })
}
