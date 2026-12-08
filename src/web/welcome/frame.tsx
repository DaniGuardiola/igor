// What igor's first screen looks like, in the Mac app before an igor runs (welcome.tsx) and in the web app of one that does
// (../routes/welcome.tsx): the mark in the middle, which moves up and makes room for the words.
import { AnimatePresence, motion, stagger, useReducedMotion, type Variants } from 'motion/react'
import { useEffect, useEffectEvent, type CSSProperties, type ReactNode } from 'react'
import { Logo } from '@web/components/shell/logo'
import { isDesktopApp } from '@web/lib/desktop'
import { cn } from '@web/lib/utils'

/** how long the mark takes back to the middle, where the app's cover has it */
export const LEAVE = 0.45

/** wherever the focus is */
export function useKey(key: string, onPress: (e: KeyboardEvent) => void) {
  const on = useEffectEvent((e: KeyboardEvent) => {
    // held down, it may be from what opened the app
    if (e.key === key && !e.repeat) onPress(e)
  })
  useEffect(() => {
    addEventListener('keydown', on)
    return () => removeEventListener('keydown', on)
  }, [])
}

/** `splash`: only the mark, in the middle. `drawing`: it still draws itself, since `drawn` milliseconds. */
export function Frame({ splash, leaving, drawing, drawn = 0, children }: { splash: boolean; leaving?: boolean; drawing: boolean; drawn?: number; children: ReactNode }) {
  const calm = useReducedMotion()
  return (
    <main style={{ '--drawn': `${drawn}ms` } as CSSProperties} className="flex min-h-dvh flex-col items-center px-6 pt-[max(3.5rem,calc(50dvh-14.5rem))] pb-6 text-center">
      <div className="size-14 shrink-0">
        {/* it moves; with Reduce Motion it goes, and comes back in its other place */}
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={calm && splash ? 'middle' : 'top'}
            layout={!calm}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.15 } }}
            transition={{ duration: calm ? 0.25 : leaving ? LEAVE : 0.75, ease: [0.5, 0, 0.1, 1] }}
            className={splash ? 'fixed inset-0 m-auto size-10' : 'size-14'}
          >
            <Logo className={cn('mark size-full', drawing && !isDesktopApp() && 'splash')} />
          </motion.div>
        </AnimatePresence>
      </div>
      <AnimatePresence mode="wait">{splash ? null : children}</AnimatePresence>
    </main>
  )
}

export const Hello = () => (
  <Part>
    <h1 className="text-[34px] leading-[1.15] font-semibold tracking-[-0.03em] sm:text-[40px]">Welcome to igor</h1>
    <p className="mx-auto mt-3 max-w-[22rem] text-[17px] leading-relaxed text-balance text-muted-foreground">Personal assistants that get things done for you, even while you’re away.</p>
  </Part>
)

const PART: Variants = { before: { opacity: 0, y: 10 }, there: { opacity: 1, y: 0, transition: { duration: 0.5, ease: [0.2, 0.7, 0.2, 1] } } }

/** Its parts appear one after the other; `slow`: when the mark is on its way up from the middle. */
export function Screen({ slow, children }: { slow?: boolean; children: ReactNode }) {
  const calm = useReducedMotion()
  const delay = calm ? stagger(0, { startDelay: slow ? 0.15 : 0 }) : stagger(slow ? 0.09 : 0.03, { startDelay: slow ? 0.45 : 0 })
  return (
    <motion.div
      initial="before"
      animate="there"
      exit={{ opacity: 0, transition: { duration: 0.15 } }}
      variants={{ there: { transition: { delayChildren: delay } } }}
      className="mt-[clamp(1.25rem,4dvh,1.75rem)] w-full max-w-[25rem]"
    >
      {children}
    </motion.div>
  )
}
export const Part = ({ className, children }: { className?: string; children: ReactNode }) => (
  <motion.div variants={PART} className={className}>
    {children}
  </motion.div>
)
