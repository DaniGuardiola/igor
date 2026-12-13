import { AnimatePresence, motion } from 'motion/react'
import { useConnection } from '@client/connection'
import { cn } from '@client/format'

/** igor doesn't answer. It comes back by itself, and then this goes. */
export function Reconnecting({ className }: { className?: string }) {
  const isAway = useConnection() === 'away'
  return (
    <div role="status" className={cn('pointer-events-none flex justify-center', className)}>
      <AnimatePresence>
        {isAway ? (
          <motion.span
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="rounded-full border bg-popover px-3 py-1 text-[12.5px] font-medium text-muted-foreground shadow-float"
          >
            Reconnecting…
          </motion.span>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
