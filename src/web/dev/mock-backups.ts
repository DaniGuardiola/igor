// Backups without a disk: whatever is asked works after a moment. MOCK_BACKUPS=failing: the last one didn't.
import type { Hono } from 'hono'
import type { BackupPlace, BackupStatus, FoundBackup } from '../../shared/types'

const PLACES: BackupPlace[] = [
  { path: '/Users/sam/Library/Mobile Documents/com~apple~CloudDocs', name: 'iCloud Drive', icon: 'cloud', detail: null },
  { path: '/Users/sam/Library/CloudStorage/ProtonDrive-sam@proton.me-folder', name: 'Proton Drive', icon: 'cloud', detail: 'sam@proton.me' },
  { path: '/Volumes/Attic', name: 'Attic', icon: 'hard-drive', detail: null },
]
/** the one that opens them all */
const KEY = 'K7QM-2XPA-9RDT-HW4C-0VBN-83JE'
const OFF: BackupStatus = { folder: null, running: false, last: null, error: null }
const DAY = 86_400_000

const at = (daysAgo: number) => new Date(new Date(Date.now() - daysAgo * DAY).setHours(3, 4, 0, 0)).toISOString()
let status: BackupStatus
let hasKey: boolean
/** who igor says it is: another one after a restore */
export let mockPid = process.pid

export function resetBackupsMock(fresh: boolean) {
  hasKey = !fresh
  status = fresh ? OFF : { folder: PLACES[0]!, running: false, last: { at: at(new Date().getHours() < 4 ? 1 : 0), sizeBytes: 48_300_000 }, error: null }
  if (!fresh && process.env.MOCK_BACKUPS === 'failing') status = { ...status, folder: PLACES[2]!, last: { ...status.last!, at: at(5) }, error: 'Can’t reach /Volumes/Attic/igor backups.' }
}

export function registerBackupsMock(app: Hono, o: { speed: number; changed: () => void; restored: () => void }) {
  const soon = (ms: number, fn: () => void) => setTimeout(fn, ms * o.speed)
  const run = () => {
    status = { ...status, running: true }
    o.changed()
    soon(2_500, () => {
      if (status.folder) status = { ...status, running: false, error: null, last: { at: new Date().toISOString(), sizeBytes: 48_700_000 } }
      o.changed()
    })
  }
  app.get('/api/backups', (c) => c.json(status))
  app.get('/api/backups/places', (c) => c.json(PLACES))
  app.put('/api/backups', async (c) => {
    const { folder } = (await c.req.json()) as { folder: string }
    const place = PLACES.find((p) => p.path === folder)
    if (!place && !/^[~/]/.test(folder)) return c.json({ error: 'Enter the whole path, like ~/Backups.' }, 400)
    if (folder.includes('nowhere')) return c.json({ error: `Can’t reach ${folder}.` }, 400)
    const key = hasKey ? null : KEY
    hasKey = true
    status = { ...status, folder: place ?? { path: folder, name: folder, icon: 'folder', detail: null } }
    run()
    return c.json({ status, key })
  })
  app.delete('/api/backups', (c) => {
    hasKey = false
    status = OFF
    return c.json(status)
  })
  app.post('/api/backups/key', (c) => c.json({ key: KEY }))
  app.post('/api/backups/run', (c) => {
    run()
    return c.json(status)
  })
  app.get('/api/backups/found', async (c) => {
    await new Promise((r) => soon(400, () => r(null)))
    const where = c.req.query('where')
    if (where?.includes('nowhere')) return c.json({ error: `Can’t reach ${where}.` }, 400)
    if (where?.includes('empty')) return c.json([])
    return c.json([0, 1, 2, 7, 14].map((d): FoundBackup => ({ file: `/igor-${d}.tar.gz.age`, place: where ?? 'iCloud Drive', at: at(d + 1), sizeBytes: 48_300_000 - d * 400_000, needsKey: !hasKey })))
  })
  app.post('/api/backups/restore', async (c) => {
    const { key } = (await c.req.json()) as { key?: string }
    await new Promise((r) => soon(1_500, () => r(null)))
    if (!hasKey && key?.toUpperCase().replace(/[^0-9A-Z]/g, '') !== KEY.replaceAll('-', '')) return c.json({ error: 'That recovery key doesn’t open this backup.' }, 400)
    soon(3_000, () => {
      mockPid++
      o.restored()
    })
    return c.json({ restarts: !process.env.MOCK_TERMINAL })
  })
}
