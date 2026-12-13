// How a chat scrolls: it stays at its end while it grows, until the person scrolls up or what's new doesn't fit; a message can be
// gone to; what comes in above doesn't move what's being read; and it opens where it was left.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReplyTo } from '@shared/api'
import type { Chat } from '@client/chat'
import type { nearest } from '@client/timeline'

interface Scrolled {
  /** what it shows; null: not loaded yet, or an empty page, which reads from its top */
  end: string | null
  /** there is more after it that isn't here */
  hasNewer: boolean
  /** goes there once, instead of to the end */
  found: ReplyTo | null
  /** what to go to for a message, which may not be shown */
  nearest: (to: ReplyTo) => ReturnType<typeof nearest>
  /** the key of the first thing that wasn't seen yet */
  unread: string | null
  /** the end is in view */
  onEnd: () => void
  /** what's new is more than a screen: it stands at its beginning */
  onPark: (key: string) => void
  /** where it was left */
  place: Chat['place']
}

/** this far from the end, the way back shows */
const FAR = 96

const find = (content: HTMLElement, key: string) => content.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)

export function useScroll({ end, hasNewer, found, place, ...o }: Scrolled) {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const stuck = useRef(true)
  const top = useRef(0)
  const wentUp = useRef(-Infinity)
  const now = useRef({ end, hasNewer, ...o })
  now.current = { end, hasNewer, ...o }
  const [isFar, setIsFar] = useState(false)
  /** something came below what's in view */
  const [isNew, setIsNew] = useState(false)

  const look = useCallback(() => {
    const el = scroller.current!
    const { end, hasNewer, onEnd } = now.current
    if (end === null) return
    const left = el.scrollHeight - el.scrollTop - el.clientHeight
    // Only moving up lets go, and only the person does that: what grows moves nothing, and what shrinks stays at its end.
    if (hasNewer) stuck.current = false
    else if (left > 1 && el.scrollTop < top.current) stuck.current = false
    else if ((left <= 1 && performance.now() - wentUp.current > 300) || (left <= 8 && el.scrollTop > top.current)) stuck.current = true
    top.current = el.scrollTop
    setIsFar(hasNewer || (!stuck.current && left > FAR))
    if (stuck.current) {
      setIsNew(false)
      if (left <= 1) onEnd()
    }
  }, [])

  /** A wheel or a key moves it up: at once, and not only when the browser has got somewhere, which what grows would undo. */
  const letGo = useCallback(() => {
    const el = scroller.current!
    if (now.current.end === null || el.scrollHeight <= el.clientHeight) return
    stuck.current = false
    wentUp.current = performance.now()
  }, [])
  useEffect(() => {
    const el = scroller.current!
    const wheel = (e: WheelEvent) => e.deltaY < 0 && letGo()
    const key = (e: KeyboardEvent) => ['ArrowUp', 'PageUp', 'Home'].includes(e.key) && letGo()
    el.addEventListener('wheel', wheel, { passive: true })
    el.addEventListener('keydown', key)
    return () => {
      el.removeEventListener('wheel', wheel)
      el.removeEventListener('keydown', key)
    }
  }, [letGo])

  /** the end was asked for while it isn't here */
  const isAwaited = useRef(false)
  /** what's new was shown from its beginning, or the person went past it */
  const passed = useRef<string | null>(null)
  const toEnd = useCallback((how: ScrollBehavior = 'instant') => {
    const el = scroller.current!
    passed.current = now.current.unread
    if (now.current.hasNewer) return void (isAwaited.current = true)
    stuck.current = true
    el.scrollTo({ top: el.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : how })
  }, [])

  /** To the end, but not past the beginning of what's new. */
  const follow = useCallback(() => {
    const el = scroller.current!
    const { unread, onPark } = now.current
    const at = unread && unread !== passed.current ? find(content.current!, unread)?.offsetTop : undefined
    if (at === undefined || at < el.scrollTop || at >= el.scrollHeight - el.clientHeight) {
      stuck.current = true
      el.scrollTop = el.scrollHeight
      return
    }
    stuck.current = false
    passed.current = unread
    el.scrollTop = top.current = at
    onPark(unread!)
  }, [])

  /** What's opened goes down from where it is. At the end it's still followed, as long as its first line stays in view. */
  const onOpen = useCallback(
    (what: Element) => {
      const wasStuck = stuck.current
      letGo()
      if (!wasStuck) return
      setTimeout(() => {
        const el = scroller.current
        if (el && what.getBoundingClientRect().top - el.getBoundingClientRect().top >= el.scrollHeight - el.scrollTop - el.clientHeight) toEnd('smooth')
      }, 250)
    },
    [letGo, toEnd],
  )

  useEffect(() => {
    const ro = new ResizeObserver(() => {
      if (now.current.end === null) return
      if (stuck.current && !now.current.hasNewer) follow()
      look()
    })
    ro.observe(content.current!)
    ro.observe(scroller.current!)
    return () => ro.disconnect()
  }, [follow, look])

  /** the first message, and where it is */
  const first = useRef<{ id: string; at: number } | null>(null)

  // where it opens
  const isLoaded = end !== null
  const isOpen = useRef(false)
  useLayoutEffect(() => {
    if (!isLoaded) return
    const wasOpen = isOpen.current
    isOpen.current = true
    const to = found && now.current.nearest(found)
    const message = to && find(content.current!, to.key)
    const left = place.current
    const was = left && find(content.current!, left.key)
    place.current = null
    passed.current = null
    if (!message && was) {
      stuck.current = false
      scroller.current!.scrollTop = top.current = was.offsetTop + left.by
      return
    }
    if (!message) return now.current.hasNewer ? toEnd() : follow()
    stuck.current = false
    const el = scroller.current!
    const page = el.clientHeight
    // not far from what they read, the way there is shown, unless what's before it would come in meanwhile
    const isNear = wasOpen && Math.abs(message.offsetTop - el.scrollTop) < 3 * page && message.offsetTop > 2 * page && !matchMedia('(prefers-reduced-motion: reduce)').matches
    // from an answer to it: the keyboard goes there, too
    if (content.current!.contains(document.activeElement)) {
      message.tabIndex = -1
      message.focus({ preventScroll: true })
    }
    message.scrollIntoView({ block: 'center', behavior: isNear ? 'smooth' : 'instant' })
    top.current = el.scrollTop
    // where the first message was doesn't count any more
    first.current = null
    if (!to.isIt) return
    // its bubbles, pictures and cards, whatever shape they have
    const lit = message.querySelector('[data-message] > *') ?? message
    const glow = (much: number, offset: number) => {
      const light = `color-mix(in oklch, var(--brand) ${much}%, transparent)`
      return { filter: `drop-shadow(0 0 1px ${light}) drop-shadow(0 0 7px ${light})`, offset }
    }
    lit.animate([glow(0, 0), glow(60, 0.15), glow(60, 0.6), glow(0, 1)], { duration: 2000, delay: isNear ? 200 : 0 })
  }, [isLoaded, found, place, toEnd, follow])

  useLayoutEffect(
    () => () => {
      const el = scroller.current!
      const at = !stuck.current && !now.current.hasNewer && [...content.current!.querySelectorAll<HTMLElement>('[data-key]')].find((x) => x.offsetTop + x.offsetHeight > el.scrollTop)
      if (at) place.current = { key: at.dataset.key!, by: el.scrollTop - at.offsetTop }
    },
    [place],
  )

  useLayoutEffect(() => {
    if (hasNewer || !isAwaited.current) return
    isAwaited.current = false
    toEnd()
  }, [hasNewer, toEnd])

  // What was the first message stays where it is when there are others before it.
  useLayoutEffect(() => {
    const el = scroller.current!
    const was = first.current && content.current!.querySelector<HTMLElement>(`[data-id="${CSS.escape(first.current.id)}"]`)
    // setting it, even to what it is, would end a scroll that's going
    if (was && !stuck.current && was.offsetTop !== first.current!.at) {
      el.scrollTop += was.offsetTop - first.current!.at
      top.current = el.scrollTop
    }
    const is = content.current!.querySelector<HTMLElement>('[data-id]')
    first.current = is && { id: is.dataset.id!, at: is.offsetTop }
  })

  // the page itself isn't drawn again when something comes while it's read
  const before = useRef({ end, hasNewer })
  useEffect(() => {
    const was = before.current
    // the rest of an earlier part isn't new
    if (was.end !== null && end !== was.end && !was.hasNewer && !hasNewer && !stuck.current) setIsNew(true)
    before.current = { end, hasNewer }
  }, [end, hasNewer])

  return { scroller, content, look, toEnd, letGo, onOpen, isFar, isNew }
}
