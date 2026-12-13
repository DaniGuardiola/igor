// The assistants' Matrix accounts.
import type { Hono } from 'hono'
import type { MatrixAccount } from '../../../shared/types'
import { answerSchema, begin, flows, running, stop } from '../mock-connect'
import { agentById } from './agents'
import { profile, setMatrixId } from './settings'
import { appEvent, nid, sleep } from './state'

/** Matrix accounts the owner added (inUseBy is filled in from the assistants). */
const seed: MatrixAccount[] = [
  { id: 'mx-1', userId: '@juniper-helper:matrix.org', homeserver: 'https://matrix-client.matrix.org', agentId: 'a-juniper', inUseBy: 'Juniper', state: 'connected', detail: null },
  { id: 'mx-2', userId: '@spare-helper:matrix.org', homeserver: 'https://matrix-client.matrix.org', agentId: null, inUseBy: null, state: 'ready', detail: null },
  { id: 'mx-3', userId: '@otto-helper:matrix.org', homeserver: 'https://matrix-client.matrix.org', agentId: 'a-otto', inUseBy: 'Otto', state: 'left', detail: 'You left the chat with Otto.' },
  { id: 'mx-4', userId: '@wren-helper:matrix.org', homeserver: 'https://matrix-client.matrix.org', agentId: 'a-wren', inUseBy: 'Wren', state: 'signed_out', detail: 'matrix.org signed it out.' },
]

export let matrixAccounts: MatrixAccount[] = []
let matrixAdded: MatrixAccount | null = null

export function resetMatrix(fresh: boolean) {
  matrixAccounts = fresh ? [] : structuredClone(seed)
  matrixAdded = null
}

/** The accounts with who uses them. */
function listMatrix(): MatrixAccount[] {
  return matrixAccounts.map((m) => {
    const a = m.agentId ? agentById(m.agentId) : undefined
    const ownerId = profile()?.matrixUserId
    return {
      ...m,
      agentId: a ? a.id : null,
      inUseBy: a ? a.name : null,
      state: !a ? 'ready' : !ownerId ? 'error' : m.state,
      detail: a && !ownerId ? 'Add your Matrix ID first, so it knows whom to talk to.' : m.detail,
    }
  })
}
/** which account, and for whom */
let asked = ''
const matrixNow = () => ({ step: running.get('matrix')?.step ?? null, added: matrixAdded })

export function matrixRoutes(app: Hono) {
  app.get('/api/matrix/accounts', (c) => c.json(listMatrix()))
  app.get('/api/matrix/setup', (c) => c.json(matrixNow()))
  app.post('/api/matrix/setup', async (c) => {
    const { again, name } = (await c.req.json()) as { again?: string; name?: string }
    if (asked !== (asked = `${again} ${name}`)) stop('matrix')
    matrixAdded = null
    begin(
      'matrix',
      'Matrix',
      () => appEvent({ type: 'agents.changed' }),
      async (f) => {
        const old = matrixAccounts.find((m) => m.id === again)
        if (old) {
          await flows.matrixAgain(f)
          old.state = 'connected'
          old.detail = null
          matrixAdded = old
          return
        }
        const userId = await flows.matrix(f, profile()?.matrixUserId ?? null, setMatrixId, name)
        matrixAdded = { id: nid('mx-'), userId, homeserver: 'https://matrix-client.matrix.org', agentId: null, inUseBy: null, state: 'waiting', detail: 'Accept the invite in Element.' }
        matrixAccounts.push(matrixAdded)
      },
    )
    return c.json(matrixNow())
  })
  app.post('/api/matrix/setup/:what{answer|act}', async (c) => {
    const f = running.get('matrix')
    const { n, values } = await answerSchema(c)
    if (!f || !(c.req.param('what') === 'act' ? await f.perform(n) : f.answer(n, values))) return c.json({ error: 'That step is over.' }, 400)
    return c.json(matrixNow())
  })
  app.delete('/api/matrix/setup', (c) => {
    stop('matrix')
    return c.json(matrixNow())
  })
  app.post('/api/matrix/accounts/:id/invite', async (c) => {
    const m = matrixAccounts.find((x) => x.id === c.req.param('id'))
    if (!m) return c.json({ error: 'No such Matrix account.' }, 404)
    await sleep(600)
    Object.assign(m, { state: 'waiting', detail: 'Accept the invite in Element.' })
    appEvent({ type: 'agents.changed' })
    return c.json(m)
  })
  app.delete('/api/matrix/accounts/:id', async (c) => {
    const m = matrixAccounts.find((x) => x.id === c.req.param('id'))
    if (!m) return c.json({ error: 'No such Matrix account.' }, 404)
    await sleep(600)
    matrixAccounts = matrixAccounts.filter((x) => x.id !== m.id)
    appEvent({ type: 'agents.changed' })
    return c.json({ ok: true })
  })
}
