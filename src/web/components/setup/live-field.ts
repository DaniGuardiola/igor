// A form field that saves itself (debounced) and follows the server while you aren't editing it, so
// changes the assistant makes in the chat show up live. Shared by the setup panel's inputs.
import { useCallback, useEffect, useRef, useState } from 'react'

/** Pending saves of every live field on a page, so "Done" can flush them first. */
export type FlushRegistry = Set<() => Promise<void>>

export function useLiveField(
  server: string,
  commit: (value: string) => Promise<unknown>,
  opts: { delay?: number; valid?: (value: string) => boolean; registry?: FlushRegistry } = {},
) {
  const { delay = 700, registry } = opts
  const [value, setValue] = useState(server)
  const [flash, setFlash] = useState(false)
  const latest = useRef(server)
  const serverRef = useRef(server)
  const focused = useRef(false)
  const dirty = useRef(false)
  const committed = useRef<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const commitRef = useRef(commit)
  commitRef.current = commit
  const validRef = useRef(opts.valid)
  validRef.current = opts.valid

  const send = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    if (!dirty.current) return
    dirty.current = false
    const v = latest.current
    if (v === serverRef.current || (validRef.current && !validRef.current(v))) return
    committed.current = v.trim()
    try {
      await commitRef.current(v)
    } catch {
      // the caller already told the owner; keep what they typed so they can fix it
    }
  }, [])

  const set = (v: string) => {
    setValue(v)
    latest.current = v
    dirty.current = true
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void send(), delay)
  }

  const sync = (to: string, glow: boolean) => {
    setValue(to)
    latest.current = to
    if (!glow) return
    setFlash(true)
    if (flashTimer.current) clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlash(false), 1800)
  }

  // Follow the server (the assistant's edits) unless you're mid-edit; your own save never glows.
  useEffect(() => {
    serverRef.current = server
    if (focused.current || dirty.current || latest.current === server) return
    sync(server, server.trim() !== committed.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server])

  useEffect(() => {
    registry?.add(send)
    return () => {
      registry?.delete(send)
      // leaving (e.g. the sheet closed): don't drop what was typed
      void send()
      if (flashTimer.current) clearTimeout(flashTimer.current)
    }
  }, [registry, send])

  return {
    value,
    flash,
    onChange: set,
    onFocus: () => {
      focused.current = true
    },
    onBlur: () => {
      focused.current = false
      if (dirty.current) void send()
      else if (latest.current !== serverRef.current) sync(serverRef.current, false)
    },
  }
}

/** True for a moment whenever `value` changes for a reason other than our own `mine`. */
export function useChangeGlow(value: unknown, mine: React.RefObject<unknown>): boolean {
  const [glow, setGlow] = useState(false)
  const prev = useRef(value)
  useEffect(() => {
    if (prev.current === value) return
    prev.current = value
    if (mine.current === value) return
    setGlow(true)
    const t = setTimeout(() => setGlow(false), 1800)
    return () => clearTimeout(t)
  }, [value, mine])
  return glow
}
