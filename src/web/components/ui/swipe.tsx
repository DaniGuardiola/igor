import { Trash2 } from 'lucide-react'
import { motion, useDragControls, useMotionValue, useTransform, animate } from 'motion/react'
import { useRef, type ReactNode } from 'react'

/** Let go further than this, it's gone */
const FAR = 96

/** A row that a finger pushes to the left, out of the list. What can be done that way also has a button somewhere. */
export function Swipe({ onAway, children }: { onAway: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const drag = useDragControls()
  const x = useMotionValue(0)
  const bin = useTransform(x, [-FAR, -FAR / 2, 0], [1, 0.5, 0])
  const letGo = () => {
    if (x.get() > -FAR) return void animate(x, 0, { duration: 0.2 })
    void animate(x, -(box.current?.offsetWidth ?? 400), { duration: 0.15 }).then(onAway)
  }
  return (
    <div ref={box} className="relative overflow-hidden rounded-xl **:focus-visible:ring-inset">
      <motion.div style={{ opacity: bin }} className="absolute inset-0 flex items-center justify-end bg-destructive pr-5 text-white" aria-hidden="true">
        <Trash2 className="size-[18px]" strokeWidth={1.75} />
      </motion.div>
      <motion.div
        drag="x"
        dragListener={false}
        dragControls={drag}
        dragConstraints={{ right: 0 }}
        dragElastic={{ right: 0 }}
        dragMomentum={false}
        dragDirectionLock
        onPointerDown={(e) => e.pointerType === 'touch' && drag.start(e)}
        onDragEnd={letGo}
        style={{ x, touchAction: 'pan-y' }}
        className="relative"
      >
        {children}
      </motion.div>
    </div>
  )
}
