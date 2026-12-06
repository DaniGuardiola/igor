import { cn } from '@web/lib/utils'

/** igor's mark: a calm ring with a dot — an eye that's paying attention. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={cn('size-6', className)} aria-hidden="true">
      <rect width="64" height="64" rx="18" className="fill-primary" />
      <circle cx="32" cy="32" r="13" fill="none" strokeWidth="5" className="stroke-brand" />
      <circle cx="32" cy="32" r="4.5" className="fill-primary-foreground" />
    </svg>
  )
}
