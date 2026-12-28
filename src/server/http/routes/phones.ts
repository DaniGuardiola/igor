// The phones with igor's app on them. Who is let in is the owner, as everywhere: a phone's id only says which one it is, so it
// can be in a list, get notifications, and be taken off.
import type { Hono } from 'hono'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import { PHONE_HEADER } from '@shared/api'
import type { Phone } from '@shared/types'
import { bus } from '../../bus'
import { getDb, now } from '../../db'
import { json, notFound } from './common'

const phoneSchema = z.object({ name: z.string().trim().min(1, 'The phone needs a name.').max(60) })
const pushSchema = z.object({ endpoint: z.url({ protocol: /^https$/ }).max(2000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }).nullable()

export const isPhone = (id: string) => !!getDb().prepare('SELECT 1 FROM phone WHERE id = ?').get(id)

/** Is it on the list? Notes that it was here, once a minute at most. */
export function seePhone(id: string): boolean {
  const phone = getDb().prepare('SELECT seen_at FROM phone WHERE id = ?').get(id) as { seen_at: string } | undefined
  if (phone && Date.now() - Date.parse(phone.seen_at) > 60_000) getDb().prepare('UPDATE phone SET seen_at = ? WHERE id = ?').run(now(), id)
  return !!phone
}

export function phoneRoutes(api: Hono) {
  api.get('/phones', (c) => {
    const phones = getDb().prepare('SELECT id, name, seen_at FROM phone ORDER BY created_at').all() as { id: string; name: string; seen_at: string }[]
    return c.json(phones.map((p): Phone => ({ id: p.id, name: p.name, seenAt: p.seen_at, here: p.id === c.req.header(PHONE_HEADER) })))
  })
  api.post('/phones', async (c) => {
    const { name } = await json(c.req, phoneSchema)
    const id = nanoid()
    getDb().prepare('INSERT INTO phone (id, name, created_at, seen_at) VALUES (?, ?, ?, ?)').run(id, name, now(), now())
    bus.publish({ type: 'phones.changed' })
    return c.json({ id }, 201)
  })
  api.put('/phones/:id/push', async (c) => {
    const push = await json(c.req, pushSchema)
    const { changes } = getDb()
      .prepare('UPDATE phone SET push = ? WHERE id = ?')
      .run(push && JSON.stringify(push), c.req.param('id'))
    if (!changes) throw notFound('Phone')
    return c.json({ ok: true })
  })
  api.delete('/phones/:id', (c) => {
    if (!getDb().prepare('DELETE FROM phone WHERE id = ?').run(c.req.param('id')).changes) throw notFound('Phone')
    bus.publish({ type: 'phones.changed' })
    return c.json({ ok: true })
  })
}
