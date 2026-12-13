import { Globe } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Select } from '@web/components/ui/input'
import { timezones } from '@client/format'

const pretty = (tz: string) => tz.replace(/_/g, ' ').replace(/\//g, ' / ')

/** The timezone as a quiet line; "Change" makes it a select. */
export function TimezoneField({ value, onChange }: { value: string; onChange: (tz: string) => void }) {
  const [open, setOpen] = useState(false)
  const options = useMemo(() => timezones(value), [value])
  if (!open)
    return (
      <p className="flex flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground">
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
    <Select aria-label="Timezone" value={value} onChange={(e) => onChange(e.target.value)} autoFocus>
      {options.map((tz) => (
        <option key={tz} value={tz}>
          {pretty(tz)}
        </option>
      ))}
    </Select>
  )
}
