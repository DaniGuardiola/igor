import { Globe } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Select } from '@web/components/ui/input'
import { cn, timezones } from '@web/lib/utils'

const pretty = (tz: string) => tz.replace(/_/g, ' ').replace(/\//g, ' / ')

/**
 * Timezone picker. `subtle` shows the value as a quiet line with a "Change" link and only opens
 * the select when asked (onboarding); otherwise it's a plain select (settings).
 */
export function TimezoneField({
  value,
  onChange,
  subtle = false,
  id,
  className,
}: {
  value: string
  onChange: (tz: string) => void
  subtle?: boolean
  id?: string
  className?: string
}) {
  const [open, setOpen] = useState(!subtle)
  const options = useMemo(() => timezones(value), [value])
  if (!open)
    return (
      <p className={cn('flex flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground', className)}>
        <Globe className="size-3.5" strokeWidth={1.75} aria-hidden />
        <span>
          Your timezone: <span className="text-foreground/80">{pretty(value)}</span>
        </span>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="rounded text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          Change
        </button>
      </p>
    )
  return (
    <Select id={id} aria-label="Timezone" value={value} onChange={(e) => onChange(e.target.value)} className={className} autoFocus={subtle}>
      {options.map((tz) => (
        <option key={tz} value={tz}>
          {pretty(tz)}
        </option>
      ))}
    </Select>
  )
}
