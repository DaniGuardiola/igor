// How a chat scrolls: it stays at its end while it grows, until the person scrolls up; a message can be gone to; and what comes
// in above doesn't move what's being read.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

interface Scrolled {
  /** what it shows; null: not loaded yet, or an empty page, which reads from its top */
  end: string | null
  /** there is more after it that isn't here */
  hasNewer: boolean
  /** goes there once, instead of to the end */
  found: { id: string } | null
  /** the end is in view */
  onEnd: () => void
}

/** this far from the end, the way back shows */
const FAR = 96

export function useScroll({ end, hasNewer, found, onEnd }: Scrolled) {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const stuck = useRef(true)
  const top = useRef(0)
  const now = useRef({ end, hasNewer, onEnd })
  now.current = { end, hasNewer, onEnd }
  const [isFar, setIsFar] = useState(false)
  /** something came below what's in view */
  const [isNew, setIsNew] = useState(false)

  const look = useCallback(() => {
    const el = scroller.current!
    const { end, hasNewer, onEnd } = now.current
    if (end === null) return
    const left = el.scrollHeight - el.scrollTop - el.clientHeight
    // Only moving up lets go, and only the person does that: what grows moves nothing.
    if (hasNewer) stuck.current = false
    else if (left <= 1) stuck.current = true
    else if (el.scrollTop < top.current) stuck.current = false
    else if (el.scrollTop > top.current && left <= 8) stuck.current = true
    top.current = el.scrollTop
    setIsFar(hasNewer || (!stuck.current && left > FAR))
    if (stuck.current) {
      setIsNew(false)
      onEnd()
    }
  }, [])

  const toEnd = useCallback((how: ScrollBehavior = 'instant') => {
    const el = scroller.current!
    stuck.current = true
    el.scrollTo({ top: el.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : how })
  }, [])

  useEffect(() => {
    const ro = new ResizeObserver(() => {
      if (now.current.end === null) return
      if (stuck.current && !now.current.hasNewer) toEnd()
      look()
    })
    ro.observe(content.current!)
    ro.observe(scroller.current!)
    return () => ro.disconnect()
  }, [toEnd, look])

  // where it opens
  const isLoaded = end !== null
  useLayoutEffect(() => {
    if (!isLoaded) return
    const message = found && content.current!.querySelector(`[data-id="${CSS.escape(found.id)}"]`)
    if (!message) return toEnd()
    stuck.current = false
    message.scrollIntoView({ block: 'center' })
    top.current = scroller.current!.scrollTop
    const lit = message.querySelector('[data-message]') ?? message
    const glow = { backgroundColor: 'var(--brand-soft)', boxShadow: '0 0 0 8px var(--brand-soft)', borderRadius: '4px' }
    lit.animate([glow, { ...glow, offset: 0.6 }, { backgroundColor: 'transparent', boxShadow: '0 0 0 8px transparent', borderRadius: '4px' }], 1800)
  }, [isLoaded, found, toEnd])

  // What was the first message stays where it is when there are others before it.
  const first = useRef<{ id: string; at: number } | null>(null)
  useLayoutEffect(() => {
    const el = scroller.current!
    const was = first.current && content.current!.querySelector<HTMLElement>(`[data-id="${CSS.escape(first.current.id)}"]`)
    if (was && !stuck.current) {
      el.scrollTop += was.offsetTop - first.current!.at
      top.current = el.scrollTop
    }
    const is = content.current!.querySelector<HTMLElement>('[data-id]')
    first.current = is && { id: is.dataset.id!, at: is.offsetTop }
  })

  // the page itself isn't drawn again when something comes while it's read
  const before = useRef(end)
  useEffect(() => {
    if (before.current !== null && end !== before.current && !stuck.current && !hasNewer) setIsNew(true)
    before.current = end
  }, [end, hasNewer])

  return { scroller, content, look, toEnd, letGo: () => void (stuck.current = false), isFar, isNew }
}
