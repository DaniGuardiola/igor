import type { ReactNode } from 'react'
import { useConnection } from '@client/connection'
import { cn } from '@client/format'
import { Button } from './button'

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-lg bg-muted away:animate-none', className)} />
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('rounded-2xl border bg-card shadow-soft', className)}>{children}</div>
}

export function Empty({ icon, title, children, className }: { icon?: ReactNode; title: string; children?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center px-6 py-10 text-center', className)}>
      {icon ? <div className="mb-3 text-subtle-foreground [&_svg]:size-6">{icon}</div> : null}
      <p className="text-[14px] font-medium">{title}</p>
      {children ? <div className="mt-1 max-w-xs text-[13.5px] text-muted-foreground">{children}</div> : null}
    </div>
  )
}

/** What should be here didn’t come. While igor can’t be reached there’s nothing to press: it comes by itself. */
export function LoadError({ text, onRetry, loading, className }: { text: string; onRetry: () => void; loading?: boolean; className?: string }) {
  const isAway = useConnection() === 'away'
  return (
    <div role="alert" className={cn('flex flex-col items-center gap-3 px-6 py-10 text-center', className)}>
      <p className="text-[14px] text-muted-foreground">{text}</p>
      {isAway ? null : (
        <Button variant="outline" size="sm" onClick={onRetry} loading={loading}>
          Try again
        </Button>
      )}
    </div>
  )
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-md border bg-muted px-1 font-sans text-[11px] font-medium text-muted-foreground">{children}</kbd>
}
