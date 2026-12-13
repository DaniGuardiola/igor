import { useEffect, useState } from 'react'
import { copy } from '@ui'

/** Copies, and is true for a moment after. */
export function useCopy(text: string): [boolean, () => void] {
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const t = setTimeout(() => setDone(false), 1500)
    return () => clearTimeout(t)
  }, [done])
  return [done, () => void copy(text).then(() => setDone(true))]
}
