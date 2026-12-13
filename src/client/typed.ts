// What was typed and isn't saved yet. This device remembers it, so a reload, Back or a restart of igor loses none of it.
import { useEffect, useState } from 'react'
import { host } from './host'

export function readTyped<T extends object>(key: string, blank: T): T {
  try {
    return { ...blank, ...JSON.parse(host.store.get(key) ?? '{}') }
  } catch {
    return blank
  }
}

export const forgetTyped = (key: string) => host.store.set(key, null)

export function useTyped<T extends object>(key: string, blank: T): [T, (change: Partial<T>) => void] {
  const [typed, setTyped] = useState(() => readTyped(key, blank))
  useEffect(() => host.store.set(key, JSON.stringify(typed)), [key, typed])
  return [typed, (change) => setTyped((t) => ({ ...t, ...change }))]
}
