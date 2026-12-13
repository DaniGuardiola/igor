// Zooming the live view on a touch screen. The computer's screen is 1440 wide, so on a phone it's a postage stamp: two
// fingers zoom it and move it around, a double tap goes in and back out, and upright it starts as high as the phone.
// One finger stays the streaming client's: it reads where the picture is on the page, so taps land right however big it is.
// These functions run in the view's page, as text (view-extras.ts): they can only use each other.

export interface Place {
  scale: number
  /** where the picture's top left corner is */
  x: number
  y: number
}
/** the picture at its own size in the page (as much of it as fits), and the page */
export interface Fit {
  width: number
  height: number
  pageWidth: number
  pageHeight: number
}

/** The nearest place without a gap next to the picture, or with the same on both sides where it's smaller than the page. */
export function settle(p: Place, fit: Fit): Place {
  const scale = Math.min(4, Math.max(1, p.scale))
  const along = (at: number, size: number, page: number) => (size <= page ? (page - size) / 2 : Math.min(0, Math.max(page - size, at)))
  return { scale, x: along(p.x, fit.width * scale, fit.pageWidth), y: along(p.y, fit.height * scale, fit.pageHeight) }
}

/** Another scale, with what is at this point of the page staying there. */
export function zoomAt(p: Place, scale: number, x: number, y: number): Place {
  const to = Math.min(4, Math.max(1, scale))
  return { scale: to, x: x - ((x - p.x) * to) / p.scale, y: y - ((y - p.y) * to) / p.scale }
}

/** Upright the picture is as high as the page, from its top left. */
export function closeUp(fit: Fit): number {
  return Math.min(4, Math.max(1, fit.pageHeight / fit.height))
}

export function zoomByTouch() {
  if (!matchMedia('(pointer: coarse)').matches) return
  const TAP_MS = 300
  const TAP_PX = 30
  /** the client's own line between a tap and a drag */
  const DRAG_PX = 10

  let box: HTMLElement
  /** the client's: exactly over the picture, and what it listens to */
  let input: HTMLElement
  let fit: Fit = { width: 0, height: 0, pageWidth: 0, pageHeight: 0 }
  let at: Place = { scale: 1, x: 0, y: 0 }
  /** where the picture is in its box */
  let own = { x: 0, y: 0 }

  const show = (p: Place, smoothly = false) => {
    at = settle(p, fit)
    box.style.transition = smoothly && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'transform .2s ease-out' : ''
    box.style.transform = `translate(${at.x - own.x * at.scale}px,${at.y - own.y * at.scale}px) scale(${at.scale})`
  }

  /** the last tap, as a part of the picture: what's typed goes there */
  let tapped: { x: number; y: number } | null = null
  const measure = () => {
    const was = fit
    // where it is by itself, to the fraction: half a pixel off is a black line once it's four times as big
    box.style.transition = ''
    box.style.transform = 'none'
    const { left, top, width, height } = input.getBoundingClientRect()
    const around = box.getBoundingClientRect()
    own = { x: left - around.left, y: top - around.top }
    fit = { width, height, pageWidth: innerWidth, pageHeight: innerHeight }
    if (!fit.width || !fit.height) return
    // another phone's side up, or the first picture: from the start. Only lower or higher: the keyboard
    if (fit.pageWidth !== was.pageWidth || fit.pageHeight === was.pageHeight || !was.width) return show({ scale: fit.pageHeight > fit.pageWidth ? closeUp(fit) : 1, x: 0, y: 0 })
    const next = settle({ ...at, scale: (at.scale * was.width) / fit.width }, fit)
    if (tapped && fit.pageHeight < was.pageHeight) {
      const y = next.y + tapped.y * fit.height * next.scale
      const x = next.x + tapped.x * fit.width * next.scale
      next.y += Math.min(0, fit.pageHeight - 80 - y) + Math.max(0, 40 - y)
      next.x += Math.min(0, fit.pageWidth - 40 - x) + Math.max(0, 40 - x)
    }
    show(next)
  }

  /** a touch for the client only: real ones that aren't for it never reach it */
  const tell = (type: string, changedTouches: Touch[], touches: Touch[]) =>
    input.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { changedTouches, touches, targetTouches: touches }))

  /** the finger the client has, as it was when it came down */
  let one: { id: number; x: number; y: number; dragged: boolean } | null = null
  let lastTap = { at: 0, x: 0, y: 0 }
  /** what's going on is ours, until every finger is up */
  let ours: 'second tap' | 'fingers' | null = null
  let last = { x: 0, y: 0, span: 0 }
  let start = last
  let kind: 'zoom' | 'move' | null = null

  const fingers = (e: TouchEvent) => {
    const [a, b] = e.touches
    return { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2, span: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) }
  }

  const down = (e: TouchEvent) => {
    const [first, second] = e.touches
    if (ours !== 'fingers' && second) {
      // the client lets go of the first finger: a drag ends where it is, and what may become a tap doesn't
      if (one?.dragged) tell('touchcancel', [first], [])
      else if (one) {
        tell('touchstart', [second], [first, second])
        tell('touchcancel', [first, second], [])
      }
      one = null
      ours = 'fingers'
    }
    if (ours === 'fingers') {
      if (second) start = last = fingers(e)
      kind = null
    } else if (Date.now() - lastTap.at < TAP_MS && Math.hypot(first.clientX - lastTap.x, first.clientY - lastTap.y) < TAP_PX) ours = 'second tap'
    else one = { id: first.identifier, x: first.clientX, y: first.clientY, dragged: false }
  }

  const move = (e: TouchEvent) => {
    if (one) one.dragged ||= Math.hypot(e.touches[0].clientX - one.x, e.touches[0].clientY - one.y) >= DRAG_PX
    if (ours !== 'fingers' || e.touches.length < 2) return
    const now = fingers(e)
    if (!kind) {
      const spread = Math.abs(now.span - start.span)
      const way = Math.hypot(now.x - start.x, now.y - start.y)
      if (Math.max(spread, way) < DRAG_PX) return
      kind = spread > way ? 'zoom' : 'move'
      last = now
      return
    }
    if (Math.abs(now.span - start.span) > 40) kind = 'zoom'
    const zoomed = kind === 'zoom' ? zoomAt(at, (at.scale * now.span) / last.span, last.x, last.y) : at
    const wanted = { ...zoomed, x: zoomed.x + now.x - last.x, y: zoomed.y + now.y - last.y }
    last = now
    show(wanted)
    if (kind === 'zoom') return
    // as far as it goes: the rest scrolls what is under the fingers
    const rest = { deltaX: at.x - wanted.x, deltaY: at.y - wanted.y }
    if (!rest.deltaX && !rest.deltaY) return
    const where = { bubbles: true, cancelable: true, clientX: now.x, clientY: now.y }
    input.dispatchEvent(new MouseEvent('mousemove', where))
    input.dispatchEvent(new WheelEvent('wheel', { ...where, ...rest }))
  }

  const up = (e: TouchEvent) => {
    const touch = e.changedTouches[0]
    if (ours === 'second tap' && e.type === 'touchend') {
      lastTap.at = 0
      const p = at.scale > 1 ? { ...at, scale: 1 } : zoomAt(at, Math.max(2.5, closeUp(fit)), touch.clientX, touch.clientY)
      show(p, true)
    }
    if (one && !one.dragged && e.type === 'touchend') {
      lastTap = { at: Date.now(), x: touch.clientX, y: touch.clientY }
      tapped = { x: (touch.clientX - at.x) / (fit.width * at.scale), y: (touch.clientY - at.y) / (fit.height * at.scale) }
    }
    if (!e.touches.length) one = null
  }

  const on = (handle: (e: TouchEvent) => void) => (e: TouchEvent) => {
    if (!e.isTrusted || !input || (e.target as Element).closest?.('#igor-touch')) return
    handle(e)
    if (!ours) return
    e.stopImmediatePropagation()
    if (e.cancelable) e.preventDefault()
    if (!e.touches.length) ours = null
  }
  const listen = { capture: true, passive: false }
  addEventListener('touchstart', on(down), listen)
  addEventListener('touchmove', on(move), listen)
  addEventListener('touchend', on(up), listen)
  addEventListener('touchcancel', on(up), listen)

  // the client makes its page after this one is there
  const wait = new MutationObserver(() => {
    const found = document.getElementById('overlayInput')
    if (!found) return
    wait.disconnect()
    input = found
    box = found.parentElement!
    box.style.transformOrigin = '0 0'
    const sizes = new ResizeObserver(measure)
    sizes.observe(box)
    sizes.observe(input)
  })
  wait.observe(document.body, { childList: true, subtree: true })
}
