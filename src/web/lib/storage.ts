// What this browser remembers. Never throws: storage can be full or blocked, and this is a convenience only.

/** the Computer page's tab that was used last */
export const COMPUTER_TAB = 'igor.computer.tab'

export function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

export function writeLocal(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // not remembered, then
  }
}
