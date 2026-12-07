// What igor says about itself and its machine, and what can be done about it from outside (src/shared/api.ts).
import { execFileSync, spawn } from 'node:child_process'
import os from 'node:os'
import type { Context, Hono } from 'hono'
import { z } from 'zod'
import type { ServiceStatus } from '@shared/types'
import { CommandError, commandStatus, linkCommand } from '../../service/command'
import { VERSION } from '../../service/install'
import { setStartsAtLogin, startsAtLogin } from '../../service/service'
import { IS_APP, IS_SERVICE } from '../config'
import type { Services } from '../services'
import { checkRemoteAccess, remoteAccess, saveRemoteAccess, webAccess, WebAccessError } from '../web-access'
import { isLocalRequest } from './auth'
import { collectNews } from './news'
import { HttpError, json } from './routes'
import { localAddress, signInLink } from './sign-in-link'
import { viewUrlFor } from './view'

let name: string | null = null
/** what its person calls the machine, which isn't its name on the network */
function machineName(): string {
  if (name) return name
  if (process.platform === 'darwin') {
    try {
      name = execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2_000 }).trim()
    } catch {}
  }
  return (name ||= os.hostname().replace(/\.local$/, ''))
}

/** Open an address in the browser of igor's own machine. */
export function openInBrowser(url: string): Promise<boolean> {
  const child = spawn(process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [url], { stdio: 'ignore' })
  return new Promise((resolve) => {
    child.on('error', () => resolve(false))
    child.on('close', (code) => resolve(code === 0))
  })
}

const remoteSchema = z.object({ publicUrl: z.string().max(500), teamDomain: z.string().max(500), aud: z.string().max(500), viewUrl: z.string().max(500) })

export function serviceRoutes(api: Hono, s: Services) {
  const isHere = (c: Context) => isLocalRequest((n) => c.req.header(n))
  const onlyHere = (c: Context) => {
    if (!isHere(c)) throw new HttpError(403, `This only works on ${machineName()}.`)
  }
  const status = (c: Context): ServiceStatus => {
    const working = s.conversation.anyRunning()
    return {
      version: VERSION.version,
      build: VERSION.build,
      install: IS_APP ? 'app' : 'source',
      pid: process.pid,
      background: IS_SERVICE,
      startsAtLogin: IS_SERVICE ? startsAtLogin() : null,
      machine: { name: machineName(), os: process.platform === 'darwin' ? 'mac' : 'other', here: isHere(c) },
      address: localAddress(),
      publicUrl: remoteAccess().publicUrl || null,
      viewUrl: viewUrlFor((n) => c.req.header(n)),
      working,
      busy: working ? 'an assistant is working' : s.computer.busy(),
      setUp: s.agents.list().some((a) => !a.setup),
    }
  }

  api.get('/service', (c) => c.json(status(c)))
  const news = collectNews(s)
  api.get('/news', (c) => c.json(news()))
  api.patch('/service', async (c) => {
    const { startsAtLogin: on } = await json(c.req, z.object({ startsAtLogin: z.boolean() }))
    if (!IS_SERVICE) throw new HttpError(409, 'igor was started in a terminal, so nothing starts it at login.')
    setStartsAtLogin(on)
    return c.json(status(c))
  })
  api.post('/service/stop', async (c) => {
    const { computer } = await json(c.req, z.object({ computer: z.boolean() }))
    // after the answer is out
    setTimeout(() => s.stop({ computer }), 50)
    return c.json({ ok: true })
  })
  api.post('/service/sign-in-link', (c) => {
    onlyHere(c)
    return c.json({ url: signInLink() })
  })
  api.post('/service/open-browser', async (c) => {
    onlyHere(c)
    if (!(await openInBrowser(signInLink()))) throw new HttpError(503, "The browser couldn't be opened.")
    return c.json({ ok: true })
  })
  api.get('/service/command', (c) => c.json(commandStatus()))
  api.post('/service/command', (c) => {
    try {
      return c.json(linkCommand())
    } catch (e) {
      if (e instanceof CommandError) throw new HttpError(409, e.message)
      throw new HttpError(409, `The command couldn't be put there: ${(e as Error).message}`)
    }
  })

  api.get('/web-access', (c) => c.json(webAccess()))
  api.put('/web-access', async (c) => {
    const input = await json(c.req, remoteSchema)
    try {
      return c.json(saveRemoteAccess(input))
    } catch (e) {
      if (e instanceof WebAccessError) throw new HttpError(400, e.message)
      throw e
    }
  })
  api.post('/web-access/check', async (c) => c.json(await checkRemoteAccess()))
}
