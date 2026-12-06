// Persistent Matrix crypto store. The on-disk format MUST stay stable: existing bot devices' E2EE
// sessions live in these files.
//
// The Rust crypto store runs on fake-indexeddb (patched in patches/ to drop finished transactions,
// which otherwise leak for the lifetime of the process). We snapshot every database whose name
// starts with the store prefix into one file (snapshot.ts), atomically, debounced 100 ms after each
// readwrite transaction and before every outgoing Matrix request (see client.ts fetchFn).
import 'fake-indexeddb/auto'
import { IDBDatabase } from 'fake-indexeddb'
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { deserialize, serialize } from './snapshot'

type Snapshot = {
  name: string
  version: number
  stores: {
    name: string
    keyPath: string | string[] | null
    autoIncrement: boolean
    indexes: { name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }[]
    entries: { key: IDBValidKey; value: unknown }[]
  }[]
}[]

export type CryptoStore = Awaited<ReturnType<typeof openCryptoStore>>

const request = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })

const complete = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.addEventListener('complete', () => resolve())
    tx.addEventListener('abort', () => reject(tx.error || new Error('Crypto storage transaction aborted')))
  })

/** stores open in this process */
const held = new Set<string>()
const watchers = new Map<string, () => void>()
const closing = new Set<string>()

const openDatabase = indexedDB.open
indexedDB.open = function (...args: Parameters<typeof openDatabase>) {
  const opening = openDatabase.apply(this, args)
  opening.addEventListener('success', () => {
    const db = opening.result
    db.addEventListener('versionchange', (event) => {
      // Rust verification objects can retain a connection after stopClient(). Cooperate with our
      // deletion only after the client has stopped and its final snapshot has been saved.
      if (event.newVersion === null && [...closing].some((prefix) => db.name.startsWith(prefix))) db.close()
    })
  })
  return opening
}

const transaction = IDBDatabase.prototype.transaction
IDBDatabase.prototype.transaction = function (...args: Parameters<typeof transaction>) {
  const tx = transaction.apply(this, args)
  if (args[1] === 'readwrite')
    tx.addEventListener('complete', () => {
      for (const [prefix, dirty] of watchers) if (this.name.startsWith(prefix)) dirty()
    })
  return tx
}

/**
 * Open (load) the crypto store snapshot at `path` into fake-indexeddb under `prefix`.
 * Takes `<path>.lock` (holds our PID); refuses if another live process holds it.
 * Public IndexedDB APIs only.
 */
export async function openCryptoStore(path: string, prefix: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const lock = path + '.lock'
  try {
    const f = await open(lock, 'wx', 0o600)
    held.add(path)
    await f.writeFile(String(process.pid))
    await f.close()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    const pid = Number(await readFile(lock, 'utf8'))
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid Matrix crypto lock; inspect it before retrying.')
    try {
      // an earlier process had this one's pid, or was this one before `bun --watch` started it again
      if (pid === process.pid && !held.has(path)) {
        await rm(lock)
        return openCryptoStore(path, prefix)
      }
      process.kill(pid, 0)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') {
        await rm(lock)
        return openCryptoStore(path, prefix)
      }
      throw e
    }
    throw new Error('This Matrix device is already open in another process (is another igor process still running?).')
  }
  let revision = 1
  let saved = 0
  let failure: unknown
  let timer: ReturnType<typeof setTimeout> | undefined
  let writing: Promise<void> = Promise.resolve()
  const databases = async () => (await indexedDB.databases()).filter((db) => db.name?.startsWith(prefix))

  async function dump() {
    const snapshot: Snapshot = []
    for (const info of await databases()) {
      const db = await request(indexedDB.open(info.name!))
      try {
        const stores: Snapshot[number]['stores'] = []
        const names = Array.from(db.objectStoreNames)
        if (names.length) {
          const tx = db.transaction(names, 'readonly')
          const done = complete(tx)
          await Promise.all(
            names.map(async (name) => {
              const store = tx.objectStore(name)
              const indexes = Array.from(store.indexNames).map((name) => {
                const i = store.index(name)
                return { name, keyPath: i.keyPath, unique: i.unique, multiEntry: i.multiEntry }
              })
              const [keys, values] = await Promise.all([request(store.getAllKeys()), request(store.getAll())])
              stores.push({
                name,
                keyPath: store.keyPath,
                autoIncrement: store.autoIncrement,
                indexes,
                entries: keys.map((key, i) => ({ key, value: values[i] })),
              })
            }),
          )
          await done
        }
        snapshot.push({ name: db.name, version: db.version, stores })
      } finally {
        db.close()
      }
    }
    const tmp = path + '.tmp'
    await writeFile(tmp, serialize(snapshot), { mode: 0o600 })
    const f = await open(tmp, 'r+')
    try {
      await f.sync()
    } finally {
      await f.close()
    }
    await rename(tmp, path)
  }

  function flush(): Promise<void> {
    writing = writing
      .then(async () => {
        if (failure) throw failure
        while (saved !== revision) {
          const current = revision
          await dump()
          saved = current
        }
      })
      .catch((error) => {
        failure = error
        throw error
      })
    return writing
  }

  try {
    let data: Buffer | undefined
    try {
      data = await readFile(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (data) {
      const snapshot = deserialize(data) as Snapshot
      if (!Array.isArray(snapshot) || snapshot.some((db) => !db.name.startsWith(prefix)))
        throw new Error('Invalid Matrix crypto store. Existing keys were preserved.')
      for (const snap of snapshot) {
        const opening = indexedDB.open(snap.name, snap.version)
        opening.onupgradeneeded = () => {
          for (const store of snap.stores) {
            const s = opening.result.createObjectStore(store.name, { keyPath: store.keyPath, autoIncrement: store.autoIncrement })
            for (const i of store.indexes) s.createIndex(i.name, i.keyPath, i)
          }
        }
        const db = await request(opening)
        try {
          if (snap.stores.length) {
            const tx = db.transaction(
              snap.stores.map((s) => s.name),
              'readwrite',
            )
            const done = complete(tx)
            for (const s of snap.stores)
              for (const e of s.entries) {
                const store = tx.objectStore(s.name)
                if (s.keyPath === null) store.put(e.value, e.key)
                else store.put(e.value)
              }
            await done
          }
        } finally {
          db.close()
        }
      }
    }
    watchers.set(prefix, () => {
      revision++
      if (!timer) {
        timer = setTimeout(() => {
          timer = undefined
          void flush().catch(() => {})
        }, 100)
        timer.unref()
      }
    })
  } catch (error) {
    held.delete(path)
    await rm(lock)
    throw error
  }

  return {
    flush,
    /** Final flush, drop the in-memory databases and release the lock. Call after stopClient(). */
    async close() {
      if (timer) clearTimeout(timer)
      timer = undefined
      watchers.delete(prefix)
      try {
        await flush()
        closing.add(prefix)
        for (const db of await databases()) await request(indexedDB.deleteDatabase(db.name!))
      } finally {
        closing.delete(prefix)
        held.delete(path)
        await rm(lock, { force: true })
      }
    },
  }
}

/** Existing snapshots own their namespace; moving the file must not change it. */
export async function storedCryptoPrefix(path: string, fallback: string) {
  let data: Buffer
  try {
    data = await readFile(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    throw error
  }
  const snapshot = deserialize(data) as Snapshot
  if (!Array.isArray(snapshot)) throw new Error('Invalid Matrix crypto store. Existing keys were preserved.')
  if (!snapshot.length) return fallback
  const prefix = typeof snapshot[0]?.name === 'string' ? snapshot[0].name.match(/^igor-[a-f0-9]{64}-/)?.[0] : undefined
  if (!prefix || snapshot.some((db) => typeof db.name !== 'string' || !db.name.startsWith(prefix)))
    throw new Error('Invalid Matrix crypto namespace. Existing keys were preserved.')
  return prefix
}
