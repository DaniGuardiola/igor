// Backups, and going back to one.
import type { Hono } from 'hono'
import { z } from 'zod'
import { BackupError } from '../../backups/archive'
import type { Services } from '../../services'
import { onlyHere } from '../service-api'
import { HttpError, json } from './common'

export function backupRoutes(api: Hono, s: Services) {
  const backups = async <T>(what: T | Promise<T>): Promise<T> => {
    try {
      return await what
    } catch (e) {
      if (e instanceof BackupError) throw new HttpError(400, e.message)
      throw e
    }
  }
  api.get('/backups', (c) => c.json(s.backups.status()))
  api.get('/backups/places', async (c) => c.json(await s.backups.places()))
  api.put('/backups', async (c) => {
    const { folder } = await json(c.req, z.object({ folder: z.string().trim().min(1, 'Choose a folder.').max(1000) }))
    return c.json(await backups(s.backups.setUp(folder)))
  })
  api.delete('/backups', (c) => c.json(s.backups.turnOff()))
  api.post('/backups/key', (c) => {
    onlyHere(c)
    const key = s.backups.key()
    if (!key) throw new HttpError(404, 'igor’s copy of the recovery key is gone.')
    return c.json({ key })
  })
  api.post('/backups/run', (c) => {
    s.backups.run()
    return c.json(s.backups.status())
  })
  api.get('/backups/found', async (c) => c.json(await backups(s.backups.found(c.req.query('where') || undefined))))
  api.post('/backups/restore', async (c) => {
    const { file, key } = await json(c.req, z.object({ file: z.string().min(1).max(1000), key: z.string().max(200).optional() }))
    return c.json(await backups(s.backups.restore(file, key)))
  })
}
