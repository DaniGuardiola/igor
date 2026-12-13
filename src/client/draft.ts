// What was typed and isn't saved yet. This device remembers it, so a reload, Back or a restart of igor loses none of it.
import { useEffect, useState } from 'react'
import { host } from './host'

export function readDraft<T extends object>(key: string, blank: T): T {
  try {
    return { ...blank, ...JSON.parse(host.store.get(key) ?? '{}') }
  } catch {
    return blank
  }
}

export const forgetDraft = (key: string) => host.store.set(key, null)

export function useDraft<T extends object>(key: string, blank: T): [T, (change: Partial<T>) => void] {
  const [draft, setDraft] = useState(() => readDraft(key, blank))
  useEffect(() => host.store.set(key, JSON.stringify(draft)), [key, draft])
  return [draft, (change) => setDraft((d) => ({ ...d, ...change }))]
}
