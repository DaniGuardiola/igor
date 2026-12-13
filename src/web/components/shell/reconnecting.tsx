import { AnimatePresence, motion } from 'motion/react'
import { useConnection } from '@client/connection'
import { cn } from '@client/format'
import { Button } from '../ui/button'

/** igor doesn't answer. It comes back by itself, and then this goes; unless the sign-in in front of it is over. */
export function Reconnecting({ className }: { className?: string }) {
  const now = useConnection()
  return (
    <div role="status" className={cn('pointer-events-none flex justify-center', className)}>
      <AnimatePresence>
        {now === 'here' ? null : (
          <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} className="flex">
            {now === 'signed-out' ? (
              // loading the page again brings the sign-in
              <Button variant="outline" size="sm" className="pointer-events-auto rounded-full bg-popover shadow-float" onClick={() => location.reload()}>
                Signed out · Sign in
              </Button>
            ) : (
              <span className="rounded-full border bg-popover px-3 py-1 text-[12.5px] font-medium text-muted-foreground shadow-float">Reconnecting…</span>
            )}
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  )
}
