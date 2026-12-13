// The few things that move by themselves.
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'

const SOFT = [0.32, 0.72, 0, 1] as const

const takeFocus = (el: HTMLElement | null) => {
  if (!el) return
  const at = document.activeElement ?? document.body
  if (at === document.body || (el.parentElement!.contains(at) && !el.contains(at))) el.focus({ preventScroll: true })
}

/** A step comes in as the last one goes, in its place, and takes the focus that one leaves behind. */
export function Fading({ id, children }: { id: string | number; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 items-start *:[grid-area:1/1]">
      <AnimatePresence initial={false}>
        <motion.div
          key={id}
          ref={takeFocus}
          tabIndex={-1}
          className="min-w-0 outline-none"
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, transition: { duration: 0.1 } }}
          transition={{ duration: 0.2, ease: SOFT }}
        >
          {children}
        </motion.div>
      </AnimatePresence>
    </div>
  )
}

/** Lands where it is; the `order`th of several, after the ones before it. */
export function Pop({ order = 0, className, children }: { order?: number; className?: string; children: ReactNode }) {
  const still = useReducedMotion()
  return (
    <motion.div
      initial={still ? false : { scale: 0.4, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ type: 'spring', stiffness: 420, damping: 24, delay: order * 0.05 }}
      className={className}
    >
      {children}
    </motion.div>
  )
}

/** where each picture is, the newest last */
const places = new Map<string, HTMLElement[]>()

/** The same picture in two places at once: the new one comes from where the other is. */
export function Glide({ id, children }: { id: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const to = ref.current!
    const all = places.get(id) ?? []
    places.set(id, all)
    const stop = fly(all.at(-1), to)
    all.push(to)
    return () => {
      stop()
      all.splice(all.indexOf(to), 1)
      if (!all.length) places.delete(id)
    }
  }, [id])
  return (
    <div ref={ref} className="w-fit shrink-0">
      {children}
    </div>
  )
}

const FLIGHT = 320
const ease = (t: number) => 1 - (1 - t) ** 3

/** A copy flies over everything, and follows where it's going: a dialog that is still coming in. */
function fly(from: HTMLElement | undefined, to: HTMLElement): () => void {
  const a = from?.getBoundingClientRect()
  if (!a?.width || a.bottom < 0 || a.top > innerHeight || matchMedia('(prefers-reduced-motion: reduce)').matches) return () => {}
  const copy = to.cloneNode(true) as HTMLElement
  copy.setAttribute('aria-hidden', 'true')
  Object.assign(copy.style, { position: 'fixed', left: '0', top: '0', margin: '0', zIndex: '70', pointerEvents: 'none', transformOrigin: '0 0' })
  document.body.append(copy)
  to.style.visibility = 'hidden'
  let frame = 0
  const start = performance.now()
  const step = () => {
    const t = Math.min(1, (performance.now() - start) / FLIGHT)
    const b = to.getBoundingClientRect()
    const between = (x: number, y: number) => x + (y - x) * ease(t)
    copy.style.transform = `translate(${between(a.left, b.left)}px, ${between(a.top, b.top)}px) scale(${between(a.width / to.offsetWidth, b.width / to.offsetWidth)})`
    if (t < 1) frame = requestAnimationFrame(step)
    else stop()
  }
  const stop = () => {
    cancelAnimationFrame(frame)
    copy.remove()
    to.style.visibility = ''
  }
  step()
  return stop
}
