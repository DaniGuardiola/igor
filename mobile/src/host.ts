// igor's UI on a phone (src/client/host.ts), and the igor it is connected to. The first thing that loads.
import { reloadAppAsync } from 'expo'
import { Directory, File, Paths } from 'expo-file-system'
import { Image } from 'expo-image'
import { addNetworkStateListener } from 'expo-network'
import { SQLiteStorage } from 'expo-sqlite/kv-store'
import { useSyncExternalStore } from 'react'
import { AppState } from 'react-native'
import { setHost, type Store } from '@client/host'
import { Phone } from '../modules/phone'
import { say } from './toast'

let isForgetting = false
/** It's forgotten. What still goes on until the app has started anew doesn't write any of it down again. */
let isGone = false

const open = (name: string) => {
  const db = new SQLiteStorage(name)
  const store: Store = {
    get: (key) => db.getItemSync(key),
    set(key, value) {
      if (isGone) return
      if (value === null) db.removeItemSync(key)
      else db.setItemSync(key, value)
    },
  }
  return { ...store, clear: () => db.clearSync(), all: () => db.getAllKeysSync().map(store.get).join() }
}
/** what the person left on this phone: drafts, what isn't sent yet, the chat they had open */
const store = open('igor')
/** what igor said (cache.ts) */
export const cache = open('cache')
export const LAST_CHAT = 'last-chat'
/** on the connect screen after a start: the address in its field, and what's said under it */
export const LEFT = { address: 'left.address', problem: 'left.problem' }

// What they gave the app, until igor has it (modules/phone makes the copies). What no draft or message waits for any more goes now.
const kept = new Directory(Paths.document, 'kept')
if (kept.exists) {
  const waiting = store.all()
  for (const copy of kept.list()) if (!waiting.includes(copy.name)) copy.delete()
}

let igor = Phone.igor()
const watchers = new Set<() => void>()
/** The one this phone is connected to. `id`: the number it knows the phone by, null until it gave one. */
export function setIgor(next: { address: string; id: string | null }) {
  if (isForgetting) return
  Phone.connect(next)
  igor = next
  for (const fn of watchers) fn()
}
export const getIgor = () => igor
export const useIgor = () =>
  useSyncExternalStore(
    (fn) => {
      watchers.add(fn)
      return () => watchers.delete(fn)
    },
    () => igor,
  )

const listeners = new Set<(awake: boolean) => void>()
const isInFront = () => AppState.currentState !== 'background'
/** it's worth asking igor again: the app is back in front, the network is another one, the person signed in */
export const wake = () => {
  for (const fn of listeners) fn(isInFront())
}
AppState.addEventListener('change', wake)
let network: string | undefined
addNetworkStateListener(({ type, isConnected }) => {
  const before = network
  network = isConnected ? type : undefined
  if (before && network && network !== before) wake()
})

/** Forgets this igor, and starts anew at the connect screen. `problem`: what it says there. */
export async function forget(problem: string | null = null) {
  if (!igor || isForgetting) return
  isForgetting = true
  const { address } = igor
  await Phone.disconnect()
  await Image.clearMemoryCache()
  cache.clear()
  store.clear()
  if (kept.exists) kept.delete()
  store.set(LEFT.address, address)
  store.set(LEFT.problem, problem)
  isGone = true
  await reloadAppAsync()
}

setHost({
  get address() {
    return igor?.address ?? ''
  },
  headers: () => (igor ? Phone.headers(igor.address) : {}),
  awake: isInFront,
  onAwake(fn) {
    listeners.add(fn)
    return () => void listeners.delete(fn)
  },
  error: (message) => say(message),
  undo: (message, back) => say(message, { label: 'Undo', onPress: back }),
  removed: () => void forget('This phone was removed from igor.'),
  store,
  cache,
  file(uri) {
    const file = new File(uri)
    return file.exists ? file : null
  },
})
