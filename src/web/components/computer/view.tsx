// The computer's live view, and what's there instead of it.
import { Link } from '@tanstack/react-router'
import { Monitor } from 'lucide-react'
import { useEffect, useState, type CSSProperties } from 'react'
import type { ComputerStatus } from '@shared/types'
import { buttonVariants } from '@web/components/ui/button'
import { Empty, Skeleton } from '@web/components/ui/misc'
import { cn } from '@client/format'

/** The page in it comes from the computer, so it is up to the assistants: it can't go anywhere but in its frame, nor open windows. */
export function LiveView({ url }: { url: string }) {
  const [there, setThere] = useState(false)
  return (
    <>
      <iframe
        src={url}
        title="The assistants’ computer"
        onLoad={() => setThere(true)}
        className="absolute inset-0 size-full border-0"
        allow="clipboard-read; clipboard-write; fullscreen; autoplay"
        sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-pointer-lock allow-downloads"
      />
      <Skeleton className={cn('pointer-events-none absolute inset-0 rounded-none bg-[#262522] transition-opacity duration-200 motion-reduce:transition-none', there && 'animate-none opacity-0')} />
    </>
  )
}

/** It runs, but igor has no address to show its screen from (ComputerStatus.noView). */
export const NoView = ({ status: c }: { status: ComputerStatus }) => (
  <Empty icon={<Monitor />} title={c.noView === 'port' && c.detail ? c.detail : 'The screen needs its own address'} className="h-full justify-center">
    {c.noView === 'port' ? null : (
      <Link to="/settings/$section" params={{ section: 'web' }} className={buttonVariants({ variant: 'outline', size: 'sm', className: 'mt-3' })}>
        Web access
      </Link>
    )}
  </Empty>
)

/**
 * Where something that fills the page goes, so that the phone's keyboard isn't over it: Safari lays the page out as if
 * there were none. Then the view is smaller, and its page (view-zoom.ts) brings what was tapped last above the keyboard.
 */
export function useAboveKeyboard(): CSSProperties {
  const [style, setStyle] = useState<CSSProperties>({})
  useEffect(() => {
    const area = window.visualViewport
    if (!area) return
    const measure = () => setStyle(area.scale === 1 && area.height < innerHeight - 1 ? { top: area.offsetTop, bottom: 'auto', height: area.height } : {})
    area.addEventListener('resize', measure)
    area.addEventListener('scroll', measure)
    return () => {
      area.removeEventListener('resize', measure)
      area.removeEventListener('scroll', measure)
    }
  }, [])
  return style
}
